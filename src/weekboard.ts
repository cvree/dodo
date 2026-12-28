// The live week channel (#this-week): one message, a Monday-to-Sunday picture plus the list under it, kept up to
// date by itself. It repaints a few seconds after anything with a day changes (a reminder, a birthday, a check-in
// logged, a habit ticked) and checks once a minute for the rest (calendar events, a day rolling over). Typing a plan
// in the channel ("dentist thu 3pm") puts it on the board. The math and drawing are in week.ts.
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Client,
  type Guild,
  type Message,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
} from "discord.js";
import type { DatabaseSync } from "node:sqlite";
import type { CheckinStore } from "./checkins.js";
import type { Store } from "./db.js";
import { FORMS, type FormSubs } from "./forms.js";
import { addDays, periodStart } from "./life/schedule.js";
import { SYSTEMS } from "./life/systems.js";
import { collectCommitments, parsePlan, type CalendarItem } from "./paper/commitments.js";
import { localClock, type Repeat } from "./time.js";
import { dayBounds } from "./timeline.js";
import { boardPng, boardSignature, boardText, clockLabel, collectWeek, dayShort, hhmmOf, weekRange, weekStart, type Board, type WeekInput, type WeekReminder } from "./week.js";

export const WEEK_CHANNEL = "this-week";
const DAY = 86_400_000;
/** Channels where people write their plans in passing ("gym thu 6pm"). */
const PLAN_CHANNELS = /^(today|ask|general|plans?|schedule|to-?dos?|tasks?)$/;

function log(...args: unknown[]): void {
  console.log(new Date().toISOString(), "[week]", ...args);
}

export interface WeekHooks {
  timezone: string;
  /** When the weekly review (and recaps) go out. */
  review: { weekday: number; hour: number };
  tidy: { weekday: number; hour: number };
  calendarEvents(guildId: string, userId: string, from: number, to: number): Promise<CalendarItem[]>;
  hasCalendar(guildId: string, userId: string): boolean;
  formSubs(guildId: string): FormSubs;
  tidyAuto(guildId: string): boolean;
  /** People with check-ins, habits, screen or game time: they can see the board when Dodo makes it. */
  recapPeople(guild: Guild): string[];
  /** A channel to sit next to when the board channel is made (#today, #weekly-recap…). */
  nearChannel(guildId: string): string | null;
}

export interface PlanRow {
  id: number;
  guild_id: string;
  user_id: string;
  day: string;
  minutes: number | null;
  text: string;
  done: number;
  created_at: number;
}

/** Plans typed into the board (or added with its ➕ button). */
export class PlanStore {
  constructor(private db: DatabaseSync) {
    db.exec(`
CREATE TABLE IF NOT EXISTS week_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  minutes INTEGER,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS week_plans_day ON week_plans(guild_id, day);`);
  }

  add(p: Omit<PlanRow, "id" | "done" | "created_at">, now = Date.now()): number {
    const r = this.db.prepare("INSERT INTO week_plans (guild_id, user_id, day, minutes, text, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(p.guild_id, p.user_id, p.day, p.minutes, p.text, now);
    return Number(r.lastInsertRowid);
  }

  get(id: number): PlanRow | null {
    return (this.db.prepare("SELECT * FROM week_plans WHERE id = ?").get(id) as unknown as PlanRow | undefined) ?? null;
  }

  between(guildId: string, from: string, to: string): PlanRow[] {
    return this.db.prepare("SELECT * FROM week_plans WHERE guild_id = ? AND day >= ? AND day <= ? ORDER BY day, minutes").all(guildId, from, to) as unknown as PlanRow[];
  }

  setDone(id: number, done: boolean): void {
    this.db.prepare("UPDATE week_plans SET done = ? WHERE id = ?").run(done ? 1 : 0, id);
  }

  remove(id: number): void {
    this.db.prepare("DELETE FROM week_plans WHERE id = ?").run(id);
  }

  /** Reminders that touch this window: due in it, or repeating (a weekly one due next week still fired this week). */
  remindersFor(guildId: string, userIds: string[], from: number, to: number): (Omit<WeekReminder, "public"> & { channel_id: string })[] {
    if (!userIds.length) return [];
    const marks = userIds.map(() => "?").join(",");
    return this.db
      .prepare(`SELECT id, user_id, channel_id, text, due_at, repeat, status FROM reminders WHERE guild_id = ? AND user_id IN (${marks}) AND ((due_at >= ? AND due_at < ?) OR (repeat IS NOT NULL AND status = 'pending'))`)
      .all(guildId, ...userIds, from, to) as never;
  }
}

/** "Thu 31 at 6 PM" for a confirmation. */
export function planWhen(day: string, minutes: number | null): string {
  const t = minutes === null ? "" : ` at ${clockLabel(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`)}`;
  return `**${dayShort(day)}**${t}`;
}

type View = { mode: "board"; viewers: string[] } | { mode: "mine"; userId: string };

export class WeekBoard {
  readonly plans: PlanStore;
  private lastSig = new Map<string, string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private calCache = new Map<string, { at: number; events: CalendarItem[] }>();
  private busy = new Set<string>();

  constructor(
    private clientOf: () => Client,
    private store: Store,
    private checkins: CheckinStore,
    private hooks: WeekHooks,
  ) {
    this.plans = new PlanStore(store.db);
  }

  private get client(): Client {
    return this.clientOf();
  }

  private today(): string {
    return localClock(this.hooks.timezone).date;
  }

  // ───────────────────────── the channel ─────────────────────────

  /** The board channel, or null when there isn't one (never made, or taken away). */
  channel(guild: Guild): TextChannel | null {
    const saved = this.store.getState(`week-chan:${guild.id}`);
    if (!saved || saved === "off") return null;
    const ch = guild.channels.cache.get(saved);
    return ch?.type === ChannelType.GuildText ? ch : null;
  }

  isBoardChannel(guildId: string, channelId: string): boolean {
    return this.store.getState(`week-chan:${guildId}`) === channelId;
  }

  /**
   * Make #this-week (or use the channel given, or one already called that). A new one is hidden from everyone
   * except the server owner and the people Dodo already tracks things for, like #weekly-recap.
   */
  async setUp(guild: Guild, where?: TextChannel): Promise<TextChannel | null> {
    const key = `week-chan:${guild.id}`;
    let ch: TextChannel | null = where ?? this.channel(guild);
    ch ??= guild.channels.cache.find((c): c is TextChannel => c.type === ChannelType.GuildText && c.name === WEEK_CHANNEL) ?? null;
    if (!ch) {
      const me = guild.members.me;
      if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) return null;
      const near = this.hooks.nearChannel(guild.id);
      const parent = near ? (guild.channels.cache.get(near) as TextChannel | undefined)?.parentId : null;
      const people = [...new Set([guild.ownerId, ...this.hooks.recapPeople(guild)])];
      ch = await guild.channels.create({
        name: WEEK_CHANNEL,
        type: ChannelType.GuildText,
        parent: parent ?? undefined,
        topic: "📅 Your week, Monday to Sunday. Updates by itself. Type a plan like “dentist thu 3pm” and it goes on the board.",
        permissionOverwrites: [
          { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
          { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory] },
          ...people.map((id) => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.SendMessages] })),
        ],
        reason: "Dodo: live week calendar",
      });
      log(`Made #${ch.name} in ${guild.name}`);
    }
    // Only a channel that's just the board gets tidied after each typed plan; a channel you pointed it at keeps its chat.
    this.store.setState(`week-own:${guild.id}`, ch.name === WEEK_CHANNEL && !where ? "1" : "0");
    // The board is about people's days: kept out of search and filing.
    this.store.upsertChannel(ch.id, guild.id, ch.name, "off");
    this.store.setChannelMode(ch.id, "off");
    if (this.store.getState(key) !== ch.id) this.store.setState(`week-msg:${guild.id}`, "");
    this.store.setState(key, ch.id);
    this.lastSig.delete(guild.id);
    await this.refresh(guild, true);
    return ch;
  }

  /** Repaint soon. Many changes in a row (a batch of birthdays) make one edit. */
  touch(guildId: string): void {
    if (this.timers.has(guildId)) return;
    this.timers.set(
      guildId,
      setTimeout(() => {
        this.timers.delete(guildId);
        const guild = this.client.guilds.cache.get(guildId);
        if (guild) void this.refresh(guild).catch((e) => log("refresh error", e));
      }, 4000),
    );
  }

  /** Every minute: make the channel the first time, then repaint if anything changed. */
  async tick(): Promise<void> {
    for (const guild of this.client.guilds.cache.values()) {
      const saved = this.store.getState(`week-chan:${guild.id}`);
      if (!saved) {
        // Made once, by itself. Delete it and it stays gone until `/calendar board`.
        await this.setUp(guild).catch((e) => log("couldn't make the week channel", e));
        if (!this.store.getState(`week-chan:${guild.id}`)) this.store.setState(`week-chan:${guild.id}`, "off");
        continue;
      }
      if (saved === "off") continue;
      if (!guild.channels.cache.has(saved)) {
        log(`#${WEEK_CHANNEL} is gone in ${guild.name}; not making it again`);
        this.store.setState(`week-chan:${guild.id}`, "off");
        continue;
      }
      await this.refresh(guild).catch((e) => log("refresh error", e));
    }
  }

  private viewers(guild: Guild, ch: TextChannel): string[] {
    return [...guild.members.cache.values()].filter((m) => !m.user.bot && ch.permissionsFor(m)?.has(PermissionFlagsBits.ViewChannel)).map((m) => m.id);
  }

  /** Build the board and edit the one message, only when something on it changed. */
  async refresh(guild: Guild, force = false): Promise<void> {
    const ch = this.channel(guild);
    if (!ch || this.busy.has(guild.id)) return;
    this.busy.add(guild.id);
    try {
      const now = Date.now();
      const start = weekStart(this.today());
      const board = await this.gather(guild, start, { mode: "board", viewers: this.viewers(guild, ch) });
      const sig = boardSignature(board, now);
      if (!force && this.lastSig.get(guild.id) === sig) return;
      const view = this.render(board, now, { title: "This week", footer: "-# Type a plan here, like “dentist thu 3pm”, and it goes on the board. I keep this up to date by myself.", hint: true });
      const payload = { ...view, components: [this.boardRow()], allowedMentions: { parse: [] } };
      const msgId = this.store.getState(`week-msg:${guild.id}`);
      const old = msgId ? await ch.messages.fetch(msgId).catch(() => null) : null;
      if (old) await old.edit({ ...payload, attachments: [] });
      else {
        const m = await ch.send(payload);
        this.store.setState(`week-msg:${guild.id}`, m.id);
      }
      this.lastSig.set(guild.id, sig);
    } finally {
      this.busy.delete(guild.id);
    }
  }

  private render(board: Board, now: number, o: { title: string; footer?: string; hint?: boolean }) {
    const updated = `Updated ${clockLabel(hhmmOf(now, this.hooks.timezone))}`;
    const png = boardPng(board, { title: o.title, updated, timeZone: this.hooks.timezone, now, hint: o.hint });
    return { content: boardText(board, now, { title: o.title, footer: o.footer }), files: [new AttachmentBuilder(png, { name: `week-${board.start}.png` })] };
  }

  private boardRow() {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("wk:add").setLabel("Add a plan").setEmoji("➕").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("wk:edit").setLabel("Done / remove").setEmoji("✅").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("wk:mine:0").setLabel("Just mine").setEmoji("👤").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("wk:mine:1").setLabel("Next week").setEmoji("⏭️").setStyle(ButtonStyle.Secondary),
    );
  }

  // ───────────────────────── gathering ─────────────────────────

  private async events(guildId: string, userId: string, from: number, to: number): Promise<CalendarItem[]> {
    if (!this.hooks.hasCalendar(guildId, userId)) return [];
    const key = `${guildId}:${userId}:${from}`;
    const hit = this.calCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.events;
    const events = await this.hooks.calendarEvents(guildId, userId, from, to).catch(() => hit?.events ?? []);
    this.calCache.set(key, { at: Date.now(), events });
    if (this.calCache.size > 200) this.calCache.delete(this.calCache.keys().next().value!);
    return events;
  }

  /** Forget cached calendar reads (after Dodo adds an event, say) and repaint. */
  calendarChanged(guildId: string): void {
    for (const k of [...this.calCache.keys()]) if (k.startsWith(`${guildId}:`)) this.calCache.delete(k);
    this.touch(guildId);
  }

  /** Everything with a day in this week, for the board's viewers or for one person. */
  async gather(guild: Guild, start: string, view: View): Promise<Board> {
    const tz = this.hooks.timezone;
    const now = Date.now();
    const today = this.today();
    const days = Array.from({ length: 8 }, (_, k) => addDays(start, k));
    const bounds = days.map((d) => dayBounds(d, tz).from);
    const ids = view.mode === "board" ? view.viewers : [view.userId];
    const shareKey = (u: string) => `week-share:${guild.id}:${u}`;
    const privateOk = (u: string) => view.mode === "mine" || ids.length === 1 || this.store.getState(shareKey(u)) === "1";
    const members = ids.map((id) => guild.members.cache.get(id)).filter((m) => m !== undefined);
    // Something said in a channel is fine to show if everyone looking at the board can open that channel.
    const canAllSee = (channelId: string) => {
      const ch = guild.channels.cache.get(channelId);
      return Boolean(ch) && members.every((m) => ch!.permissionsFor(m)?.has(PermissionFlagsBits.ViewChannel));
    };
    const people = members.map((m) => ({ id: m.id, name: m.displayName, privateOk: privateOk(m.id) }));

    const reminders = this.plans.remindersFor(guild.id, ids, bounds[0]!, bounds[7]!).map((r) => ({ ...r, repeat: (r.repeat as Repeat | null) ?? null, public: view.mode === "mine" || canAllSee(r.channel_id) }));

    const planChannels = this.store.channels(guild.id).filter((c) => PLAN_CHANNELS.test(c.name)).map((c) => c.id);
    const recent = this.store.messagesSince(guild.id, now - 14 * DAY, planChannels);
    const commitments: WeekInput["commitments"] = [];
    for (const p of people) {
      const calendar = p.privateOk ? await this.events(guild.id, p.id, bounds[0]!, bounds[7]!) : [];
      const posts = recent.filter((m) => m.author_id === p.id).map((m) => ({ id: m.id, channelId: m.channel_id, authorId: m.author_id, content: m.content, createdAt: m.created_at }));
      for (const c of collectCommitments({ timeZone: tz, planDate: start, horizonDays: 6, cutoff: now, calendar, reminders: [], birthdays: [], posts, accepted: [] })) {
        commitments.push({ user_id: p.id, key: c.key, day: c.day, at: c.at, text: c.text, source: c.source, public: c.source === "post" && Boolean(c.evidence.channelId) && (view.mode === "mine" || canAllSee(c.evidence.channelId!)) });
      }
    }

    const checkins: WeekInput["checkins"] = [];
    for (const u of this.checkins.active(guild.id).filter((x) => ids.includes(x.user_id))) {
      const tr = this.checkins.tracker(guild.id, u.tracker_id);
      if (!tr) continue;
      const doneDays = [...new Set(this.checkins.logs(guild.id, u.user_id, tr.id, start).map((l) => l.day))];
      checkins.push({ user_id: u.user_id, id: tr.id, name: tr.name, emoji: tr.emoji, at: u.ask_at, private: u.private === 1, doneDays });
    }

    const habits: WeekInput["habits"] = [];
    for (const uid of ids) {
      const lu = this.store.lifeUser(guild.id, uid);
      if (!lu || lu.digest === "off") continue;
      const logs = this.store.lifeLogs(guild.id, uid, start).filter((l) => l.result === "done");
      for (const [sid, st] of this.store.lifeStates(guild.id, uid)) {
        const s = SYSTEMS.find((x) => x.id === sid);
        if (!s || !st.on || ["once", "ongoing", "as-needed"].includes(s.cadence)) continue;
        const dueDays = s.cadence === "daily" ? [] : days.slice(0, 7).filter((d) => periodStart(s, d) === d);
        if (s.cadence !== "daily" && !dueDays.length) continue;
        habits.push({ user_id: uid, id: s.id, name: s.name, emoji: s.emoji, cadence: s.cadence, slot: s.slot, dueDays, doneDays: logs.filter((l) => l.system_id === sid).map((l) => l.day) });
      }
    }

    const forms: WeekInput["forms"] = [];
    const subs = this.hooks.formSubs(guild.id);
    for (const uid of ids) {
      for (const [fid, s] of Object.entries(subs[uid] ?? {})) {
        const f = FORMS.find((x) => x.id === fid);
        if (f && s.on) forms.push({ user_id: uid, id: f.id, name: f.name, emoji: f.emoji, every: f.every, day: s.day, hour: s.hour });
      }
    }

    const recapPeople = this.hooks.recapPeople(guild).filter((id) => ids.includes(id));
    const dodo: WeekInput["dodo"] =
      view.mode === "board"
        ? { review: this.hooks.review, recapFor: recapPeople, tidy: this.hooks.tidyAuto(guild.id) ? this.hooks.tidy : undefined }
        : recapPeople.length
          ? { review: this.hooks.review, recapFor: recapPeople }
          : {};

    return collectWeek({
      start,
      today,
      now,
      timeZone: tz,
      people,
      bounds,
      plans: this.plans.between(guild.id, start, days[6]!).filter((p) => ids.includes(p.user_id) || view.mode === "board"),
      reminders,
      commitments,
      birthdays: this.store.birthdays(guild.id),
      checkins,
      habits,
      forms,
      dodo,
    });
  }

  // ───────────────────────── one person's view ─────────────────────────

  /** Your week (or next week), private things included, just for you. Also what `/calendar week` shows. */
  async personal(guild: Guild, userId: string, offset = 0) {
    const start = addDays(weekStart(this.today()), offset * 7);
    const board = await this.gather(guild, start, { mode: "mine", userId });
    const now = Date.now();
    const view = this.render(board, now, { title: offset === 0 ? "Your week" : offset === 1 ? "Next week" : `Week of ${weekRange(start)}` });
    const ch = this.channel(guild);
    const shared = this.store.getState(`week-share:${guild.id}:${userId}`) === "1";
    const others = ch ? this.viewers(guild, ch).filter((id) => id !== userId).length : 0;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`wk:mine:${offset - 1}`).setEmoji("◀️").setLabel("Earlier").setStyle(ButtonStyle.Secondary).setDisabled(offset <= -4),
      new ButtonBuilder().setCustomId(`wk:mine:${offset + 1}`).setEmoji("▶️").setLabel("Later").setStyle(ButtonStyle.Secondary).setDisabled(offset >= 8),
      new ButtonBuilder().setCustomId("wk:add").setLabel("Add a plan").setEmoji("➕").setStyle(ButtonStyle.Primary),
    );
    if (ch && others > 0) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`wk:share:${shared ? "off" : "on"}`)
          .setEmoji(shared ? "🙈" : "👀")
          .setLabel(shared ? "Hide my private things on the board" : "Show my private things on the board")
          .setStyle(ButtonStyle.Secondary),
      );
    }
    const note = ch
      ? `\n-# ${others > 0 ? `${shared ? "Your private things (DM-only check-ins, calendar, forms, DM reminders) show on" : "Your private things stay off"} <#${ch.id}> since ${others} other${others === 1 ? "" : "s"} can see it.` : `The live board is in <#${ch.id}>.`}`
      : "\n-# Want this as a live channel that updates by itself? `/calendar board`";
    return { content: (view.content + note).slice(0, 1990), files: view.files, components: [row] };
  }

  // ───────────────────────── typing plans in the channel ─────────────────────────

  /** A message in the board channel: a plan goes on the board; the channel stays just the board. */
  async onMessage(m: Message): Promise<boolean> {
    if (!m.guild || !this.isBoardChannel(m.guild.id, m.channelId)) return false;
    const own = this.store.getState(`week-own:${m.guild.id}`) === "1";
    const plan = parsePlan(m.content, m.createdTimestamp, this.hooks.timezone);
    let reply: Message | null = null;
    if (plan && plan.day && !plan.cancel) {
      const id = this.plans.add({ guild_id: m.guild.id, user_id: m.author.id, day: plan.day, minutes: plan.minutes, text: plan.text });
      await m.react("📌").catch(() => {});
      reply = await m
        .reply({
          content: `📌 **${plan.text}** is on ${planWhen(plan.day, plan.minutes)}.${plan.day > addDays(weekStart(this.today()), 6) ? " It shows up when that week comes." : ""}`,
          components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`wk:undo:${id}`).setLabel("Undo").setStyle(ButtonStyle.Secondary))],
          allowedMentions: { parse: [] },
        })
        .catch(() => null);
      this.touch(m.guild.id);
    } else if (own) {
      reply = await m
        .reply({ content: "I couldn't find a day in that. Try something like **dentist thu 3pm**, **call mom tomorrow**, or **trip 1/9**.", allowedMentions: { parse: [] } })
        .catch(() => null);
    } else {
      return false; // ordinary chat in a channel you share with the board
    }
    // In #this-week the note and the typed line go away after a bit, so the channel stays just the board.
    setTimeout(() => {
      void reply?.delete().catch(() => {});
      if (own) void m.delete().catch(() => {});
    }, 20_000);
    return true;
  }

  // ───────────────────────── buttons ─────────────────────────

  private addModal(): ModalBuilder {
    return new ModalBuilder()
      .setCustomId("wkm:add")
      .setTitle("Add a plan")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("what").setLabel("What?").setPlaceholder("Dentist").setStyle(TextInputStyle.Short).setMaxLength(120).setRequired(true)),
        new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder().setCustomId("when").setLabel("When?").setPlaceholder("thu 3pm · tomorrow · friday · 1/9 10am").setStyle(TextInputStyle.Short).setMaxLength(60).setRequired(true)),
      );
  }

  private editView(guild: Guild, userId: string) {
    const start = weekStart(this.today());
    const mine = this.plans.between(guild.id, addDays(start, -7), addDays(start, 13)).filter((p) => p.user_id === userId).slice(-25);
    if (!mine.length) return { content: "You have no plans on the board yet. Type one in the channel, like **gym thu 6pm**, or tap ➕.", components: [] };
    const opts = mine.map((p) => ({ label: `${dayShort(p.day)} · ${p.text}`.slice(0, 100), value: String(p.id), emoji: p.done ? "✅" : "📌" }));
    return {
      content: "Tick off a plan, or take one off the board:",
      components: [
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId("wk:done").setPlaceholder("✅ Mark done (or not done)").addOptions(opts)),
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder().setCustomId("wk:del").setPlaceholder("🗑️ Remove").addOptions(opts)),
      ],
    };
  }

  async onInteraction(i: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction): Promise<void> {
    const guild = i.guild ?? (this.client.guilds.cache.size === 1 ? this.client.guilds.cache.first()! : null);
    if (!guild) return void i.reply({ content: "Open this from the server.", ephemeral: true });
    const [, action, arg] = i.customId.split(":");
    const ephemeral = Boolean(i.guildId);

    if (i.isModalSubmit()) {
      const what = i.fields.getTextInputValue("what").trim();
      const when = i.fields.getTextInputValue("when").trim();
      const plan = parsePlan(`${what} ${when}`, Date.now(), this.hooks.timezone);
      if (!plan?.day) return void i.reply({ content: `I couldn't tell the day from “${when}”. Try **thu 3pm**, **tomorrow**, **friday** or **1/9 10am**.`, ephemeral });
      const id = this.plans.add({ guild_id: guild.id, user_id: i.user.id, day: plan.day, minutes: plan.minutes, text: what });
      this.touch(guild.id);
      return void i.reply({
        content: `📌 **${what}** is on ${planWhen(plan.day, plan.minutes)}.`,
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(`wk:undo:${id}`).setLabel("Undo").setStyle(ButtonStyle.Secondary))],
        ephemeral,
      });
    }

    if (i.isStringSelectMenu()) {
      const plan = this.plans.get(Number(i.values[0]));
      if (!plan || plan.user_id !== i.user.id) return void i.update({ content: "That plan is gone.", components: [] });
      if (action === "done") this.plans.setDone(plan.id, plan.done !== 1);
      else this.plans.remove(plan.id);
      this.touch(guild.id);
      const view = this.editView(guild, i.user.id);
      const what = action === "done" ? (plan.done === 1 ? `↩️ **${plan.text}** isn't done after all.` : `✅ **${plan.text}**: done.`) : `🗑️ Took **${plan.text}** off the board.`;
      return void i.update({ content: `${what}\n${view.content}`, components: view.components });
    }

    switch (action) {
      case "add":
        return void i.showModal(this.addModal());
      case "edit":
        return void i.reply({ ...this.editView(guild, i.user.id), ephemeral });
      case "undo": {
        const plan = this.plans.get(Number(arg));
        if (!plan || plan.user_id !== i.user.id) return void i.reply({ content: "Only the person who added it can undo it.", ephemeral: true });
        this.plans.remove(plan.id);
        this.touch(guild.id);
        return void i.update({ content: `↩️ Took **${plan.text}** off the board.`, components: [] });
      }
      case "share": {
        this.store.setState(`week-share:${guild.id}:${i.user.id}`, arg === "on" ? "1" : "0");
        this.touch(guild.id);
        const view = await this.personal(guild, i.user.id, 0);
        return void i.update({ ...view, attachments: [] });
      }
      case "mine": {
        const offset = Math.max(-4, Math.min(8, Number(arg) || 0));
        const fromBoard = i.message && this.isBoardChannel(guild.id, i.message.channelId) && i.message.id === this.store.getState(`week-msg:${guild.id}`);
        await (fromBoard ? i.deferReply({ ephemeral }) : i.deferUpdate());
        const view = await this.personal(guild, i.user.id, offset);
        return void (await i.editReply({ ...view, attachments: [] }));
      }
    }
  }
}
