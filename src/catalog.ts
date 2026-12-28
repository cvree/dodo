// Everything Dodo knows about its own commands: what each one does, what it needs, which ones are
// settings a person can change by asking, and how the features feed each other (check-ins show up in
// the recap, the paper and your day…). Built from the real slash command definitions, so it can't drift
// from what Discord shows. Pure: used to answer "how do X and Y work together", to check a change the AI
// suggests before it runs, and to turn "/printout now day:yesterday" text into a call.

import { ApplicationCommandOptionType as T } from "discord.js";
import { commandData } from "./commands.js";
import { describeCall, legacyName, permissionFor, type CommandCall, type OptionValue } from "./intents.js";

export interface CatalogOption {
  name: string;
  description: string;
  kind: "text" | "number" | "yes/no" | "channel" | "file" | "other";
  required: boolean;
  choices?: string[];
  min?: number;
  max?: number;
  /** Names a check-in, a life system or similar: the value is filled from the server's own list. */
  autocomplete?: boolean;
}

export interface CatalogEntry {
  /** As typed: "/checkin time", "/server tidy settings". */
  path: string;
  /** The call with no options yet. */
  call: CommandCall;
  description: string;
  options: CatalogOption[];
  /** A setting someone may change just by asking (after a confirm tap). Nothing that deletes. */
  changeable: boolean;
  /** Needs Manage Channels or Manage Roles. */
  admin: boolean;
}

/**
 * Settings: the calls "change X for me" may make. Anything that forgets data, removes something, undoes a
 * tidy or moves messages stays a deliberate slash command.
 */
export const CHANGEABLE = new Set([
  "/checkin on",
  "/checkin off",
  "/checkin time",
  "/checkin where",
  "/checkin life on",
  "/checkin life off",
  "/checkin life checkins",
  "/printout schedule",
  "/printout edition",
  "/printout exclude",
  "/printout include",
  "/screentime on",
  "/screentime off",
  "/screentime goal",
  "/games on",
  "/games off",
  "/games limit",
  "/recap share",
  "/recap channel",
  "/birthdays add",
  "/calendar connect",
  "/calendar board",
  "/server tidy settings",
  "/server tidy pin",
  "/server tidy unpin",
  "/server mode",
]);

interface RawOption {
  name: string;
  description: string;
  type: number;
  required?: boolean;
  autocomplete?: boolean;
  choices?: { name: string; value: string | number }[];
  min_value?: number;
  max_value?: number;
  options?: RawOption[];
}

function kindOf(type: number): CatalogOption["kind"] {
  if (type === T.String) return "text";
  if (type === T.Integer || type === T.Number) return "number";
  if (type === T.Boolean) return "yes/no";
  if (type === T.Channel) return "channel";
  if (type === T.Attachment) return "file";
  return "other";
}

function leafOptions(raw: RawOption[] | undefined): CatalogOption[] {
  return (raw ?? []).map((o) => ({
    name: o.name,
    description: o.description,
    kind: kindOf(o.type),
    required: Boolean(o.required),
    ...(o.choices?.length ? { choices: o.choices.map((c) => String(c.value)) } : {}),
    ...(o.min_value !== undefined ? { min: o.min_value } : {}),
    ...(o.max_value !== undefined ? { max: o.max_value } : {}),
    ...(o.autocomplete ? { autocomplete: true } : {}),
  }));
}

function entry(call: CommandCall, description: string, options: RawOption[] | undefined): CatalogEntry {
  const path = describeCall({ command: call.command, group: call.group, sub: call.sub });
  const need = permissionFor(legacyName(call));
  return { path, call, description, options: leafOptions(options), changeable: CHANGEABLE.has(path), admin: need !== null };
}

/** Every command a person can type, one entry per subcommand. */
export function buildCatalog(data: readonly unknown[] = commandData): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  for (const builder of data) {
    const c = builder as { name: string; description: string; options?: RawOption[] };
    const subs = (c.options ?? []).filter((o) => o.type === T.Subcommand || o.type === T.SubcommandGroup);
    if (!subs.length) {
      out.push(entry({ command: c.name }, c.description, c.options));
      continue;
    }
    for (const s of subs) {
      if (s.type === T.Subcommand) out.push(entry({ command: c.name, sub: s.name }, s.description, s.options));
      else for (const ss of s.options ?? []) out.push(entry({ command: c.name, group: s.name, sub: ss.name }, ss.description, ss.options));
    }
  }
  return out;
}

export const CATALOG: CatalogEntry[] = buildCatalog();

// ───────────────────────── how the features fit together ─────────────────────────

export interface Feature {
  key: string;
  name: string;
  emoji: string;
  /** The commands that belong to it. */
  commands: string[];
  /** What it is, in a line. */
  what: string;
  /** Where its information comes from. */
  reads: string;
  /** Other features that use what this one collects. */
  feeds: string[];
  /** Plain words that work for it. */
  say: string[];
}

export const FEATURES: Feature[] = [
  {
    key: "saving",
    name: "Saving and filing",
    emoji: "🗂️",
    commands: ["/server mode"],
    what: "Everything posted in a 🧠 full channel is saved, sorted into a collection and searchable; 🔐 save-only channels are kept but never sent to the AI.",
    reads: "Your server's messages, links and photos",
    feeds: ["answers", "paper", "timeline", "recap"],
    say: ["remember that the wifi password is …", "what did I save about tacos"],
  },
  {
    key: "answers",
    name: "Asking Dodo",
    emoji: "💬",
    commands: ["/dodo", "/guide"],
    what: "Ask anything in a DM, #ask, by @-ing Dodo, or with /dodo say:. Dodo works out whether you want something done, one thing found, everything related, or help with a command.",
    reads: "Saved messages, your Instagram saves, reminders, your calendar and game time (calendar and games only where just you can see)",
    feeds: [],
    say: ["find everything related to my skin routine", "how does the recap use my check-ins", "move my weight check-in to 8am"],
  },
  {
    key: "reminders",
    name: "Reminders",
    emoji: "⏰",
    commands: [],
    what: "Say \"remind me to … at 5pm\" anywhere and Dodo pings you then. No command needed.",
    reads: "What you write",
    feeds: ["timeline", "paper", "answers"],
    say: ["remind me to call mom sunday at 4pm"],
  },
  {
    key: "checkins",
    name: "Daily check-ins",
    emoji: "✅",
    commands: ["/checkin log", "/checkin on", "/checkin off", "/checkin time", "/checkin where", "/checkin list", "/checkin history", "/checkin new", "/checkin chart"],
    what: "Dodo DMs you a question (weight, sleep, water…) at the time you pick, with one-tap answers, and logs it in the channel you choose.",
    reads: "Your answers, and lines like \"weight 178.6 10:20am\" in your log channel",
    feeds: ["recap", "paper", "timeline", "charts"],
    say: ["log weight 178.6 at 7am", "start a sleep check-in", "move my weight check-in to 8am"],
  },
  {
    key: "life",
    name: "Life systems",
    emoji: "🧭",
    commands: ["/checkin life board", "/checkin life start", "/checkin life system", "/checkin life guide", "/checkin life on", "/checkin life off"],
    what: "52 small systems by life area, each with a step-by-step setup and weekly check-offs.",
    reads: "Your check-offs",
    feeds: ["recap", "paper", "timeline"],
    say: ["show my life systems"],
  },
  {
    key: "charts",
    name: "Charts",
    emoji: "📈",
    commands: ["/checkin chart", "/checkin history"],
    what: "Line charts of any number you log (weight, skin score…).",
    reads: "Check-in logs",
    feeds: [],
    say: ["chart my weight this month"],
  },
  {
    key: "paper",
    name: "Your paper (printout / Dodo Daily)",
    emoji: "🗞️",
    commands: ["/printout now", "/printout schedule", "/printout preview", "/printout sources", "/printout why", "/printout edition", "/printout exclude", "/printout include"],
    what: "A printable PDF of your day: classic one sheet, or the four-page Dodo Daily with goals, schedule, news, quotes, vocab and puzzles.",
    reads: "Calendar, reminders, habits and check-ins, saved messages, #vocab-words, quote threads, birthdays, weather and the news",
    feeds: [],
    say: ["print my paper", "send my paper every morning", "switch to the four page paper"],
  },
  {
    key: "timeline",
    name: "Your day",
    emoji: "📅",
    commands: ["/timeline"],
    what: "Today or yesterday in time order: games, habits, saves, reminders, calendar and screen time.",
    reads: "Everything that has a time on it",
    feeds: ["paper"],
    say: ["what did I do yesterday"],
  },
  {
    key: "recap",
    name: "Weekly recap",
    emoji: "📊",
    commands: ["/recap now", "/recap share", "/recap channel", "/recap review"],
    what: "Every Sunday, one post per person in #weekly-recap: trends, habits x/7, screen and game time, what went well and what slipped. No streaks.",
    reads: "Check-ins, habits, screen time and game time from the last 7 days",
    feeds: ["paper"],
    say: ["how was my week", "post my recap"],
  },
  {
    key: "screen",
    name: "Screen time",
    emoji: "📱",
    commands: ["/screentime on", "/screentime off", "/screentime goal", "/screentime week", "/screentime guide", "/screentime forget"],
    what: "Send your iPhone Screen Time screenshot each evening and Dodo reads the totals.",
    reads: "Your screenshots",
    feeds: ["recap", "timeline", "paper"],
    say: ["turn on screen time", "set my screen time goal to 3 hours"],
  },
  {
    key: "games",
    name: "Game time",
    emoji: "🎮",
    commands: ["/games on", "/games off", "/games week", "/games limit", "/games forget"],
    what: "Notes when Discord shows you playing a game, and DMs you after a long session if you set a limit.",
    reads: "Discord's \"Playing…\" status",
    feeds: ["recap", "timeline", "answers"],
    say: ["my game time this week", "set a 2 hour game limit"],
  },
  {
    key: "food",
    name: "What I ate",
    emoji: "🍽️",
    commands: ["/macro"],
    what: "A day's food with calories, protein, sugar and more, read from your dated food posts and package photos.",
    reads: "Your food lines (like \"12.19 lunch …\") and photos",
    feeds: ["paper"],
    say: ["what did I eat yesterday", "how much protein today"],
  },
  {
    key: "igsaves",
    name: "Instagram saves",
    emoji: "🔖",
    commands: ["/saves"],
    what: "Your Instagram saves in folders, searchable by meaning. Private to you.",
    reads: "Reels you share to Dodo and Instagram's export file",
    feeds: ["answers"],
    say: ["find that pasta reel I saved", "search my saves for gym"],
  },
  {
    key: "birthdays",
    name: "Birthdays",
    emoji: "🎂",
    commands: ["/birthdays add", "/birthdays list"],
    what: "Dodo DMs you before each birthday (1 day before and the day of, unless you change it).",
    reads: "\"Mom's birthday is March 3\" anywhere, or /birthdays add",
    feeds: ["paper"],
    say: ["mom's birthday is march 3", "upcoming birthdays"],
  },
  {
    key: "calendar",
    name: "Google Calendar",
    emoji: "📆",
    commands: ["/calendar connect", "/calendar week", "/calendar board", "/calendar disconnect"],
    what: "Reads your next events and can add things you mention to your calendar. /calendar board keeps a live Monday-Sunday board in #this-week with your plans, reminders, events, birthdays and habits; type \"dentist thu 3pm\" there to add one.",
    reads: "Your Google Calendar",
    feeds: ["paper", "timeline", "answers"],
    say: ["what's on my calendar"],
  },
  {
    key: "server",
    name: "Keeping the server tidy",
    emoji: "🧹",
    commands: ["/server plan", "/server optimize", "/server tidy now", "/server tidy settings", "/server tidy archive", "/server transfer", "/server undo", "/server roles", "/server welcome", "/server patchnotes"],
    what: "Organizes channels by life area inside your own categories, a Sunday tidy, archives quiet channels. Every change previews first and undoes in one tap. #patch-notes gets an MS Paint drawing of what changed after every update.",
    reads: "How much each channel is used",
    feeds: [],
    say: ["tidy the server"],
  },
];

const FEATURE_BY_KEY = new Map(FEATURES.map((f) => [f.key, f]));

/** The features that use what `key` collects, and the ones it uses. */
export function connections(key: string): { feeds: Feature[]; fedBy: Feature[] } {
  const f = FEATURE_BY_KEY.get(key);
  return {
    feeds: (f?.feeds ?? []).map((k) => FEATURE_BY_KEY.get(k)!).filter(Boolean),
    fedBy: FEATURES.filter((o) => o.feeds.includes(key)),
  };
}

/** Which features some words are about ("my check-ins and the paper" → checkins, paper). */
export function featuresIn(text: string): Feature[] {
  const t = text.toLowerCase();
  const words: Record<string, RegExp> = {
    saving: /\b(sav(e|ed|ing)|fil(e|ed|ing)|collections?|channel modes?|modes?)\b/,
    answers: /\b(ask(ing)?|answers?|search(ing)?|find(ing)?)\b/,
    reminders: /\breminders?\b|\bremind\b/,
    checkins: /\bcheck-?ins?\b|\bhabits?\b|\bweight\b|\bsleep\b|\bwater\b/,
    life: /\blife systems?\b|\bsystems\b/,
    charts: /\bcharts?\b|\bgraphs?\b/,
    paper: /\bpaper\b|\bprintouts?\b|\bprint ?out\b|\bdodo daily\b/,
    timeline: /\btimeline\b|\bmy day\b/,
    recap: /\brecaps?\b|\bmy week\b|\bweekly\b/,
    screen: /\bscreen ?time\b/,
    games: /\bgames?\b|\bgaming\b|\bgame time\b/,
    food: /\bmacros?\b|\bfood\b|\bcalories\b|\bprotein\b|\bwhat i ate\b/,
    igsaves: /\binstagram\b|\big saves\b|\breels?\b|\b\/saves\b/,
    birthdays: /\bbirthdays?\b/,
    calendar: /\bcalendar\b/,
    server: /\bserver\b|\btidy\b|\bchannels\b|\barchive\b/,
  };
  const hits = FEATURES.filter((f) => words[f.key]?.test(t));
  for (const e of CATALOG) {
    if (t.includes(e.path) || t.includes("/" + e.call.command + " ")) {
      const f = FEATURES.find((x) => x.commands.some((c) => c.startsWith("/" + e.call.command)));
      if (f && !hits.includes(f)) hits.push(f);
    }
  }
  return hits;
}

// ───────────────────────── text for people and for the AI ─────────────────────────

function optionText(o: CatalogOption): string {
  const bits: string[] = [];
  if (o.choices) bits.push(o.choices.join("|"));
  else if (o.kind !== "text") bits.push(o.kind);
  if (o.min !== undefined || o.max !== undefined) bits.push(`${o.min ?? ""}-${o.max ?? ""}`);
  return `${o.name}${o.required ? "" : "?"}${bits.length ? `(${bits.join(" ")})` : ""}`;
}

/** One line per command, with its options, and the feature map: what the AI reads before answering about Dodo. */
export function catalogText(catalog: CatalogEntry[] = CATALOG): string {
  const lines = catalog.map((e) => {
    const opts = e.options.map(optionText).join(" ");
    const tags = [e.changeable ? "setting" : "", e.admin ? "admin" : ""].filter(Boolean).join(",");
    return `${e.path}${opts ? " " + opts : ""} — ${e.description}${tags ? ` [${tags}]` : ""}`;
  });
  const feats = FEATURES.map((f) => {
    const feeds = f.feeds.map((k) => FEATURE_BY_KEY.get(k)?.name).filter(Boolean);
    return `${f.emoji} ${f.name}: ${f.what} Reads: ${f.reads}.${feeds.length ? ` Feeds: ${feeds.join(", ")}.` : ""}${f.commands.length ? ` Commands: ${f.commands.join(", ")}.` : ""} Plain words: ${f.say.map((s) => `"${s}"`).join(", ")}.`;
  });
  return `COMMANDS (option? = optional)\n${lines.join("\n")}\n\nFEATURES AND HOW THEY CONNECT\n${feats.join("\n")}`;
}

/** The whole map, no AI: what feeds what. For "how do the commands connect?" */
export function mapText(): string {
  const lines = FEATURES.filter((f) => f.feeds.length || FEATURES.some((o) => o.feeds.includes(f.key))).map((f) => {
    const into = f.feeds.map((k) => FEATURE_BY_KEY.get(k)!).map((x) => `${x.emoji} ${x.name}`);
    return `${f.emoji} **${f.name}**${into.length ? ` → ${into.join(", ")}` : " (shows what the others collect)"}`;
  });
  return [
    "**🧭 How Dodo's parts feed each other**",
    "Each line is a feature and where what it collects shows up next.",
    ...lines,
    "",
    "_Ask about any pair, like \"how do my check-ins get into the paper?\", or tell me what to change: \"send my paper in the morning and ask weight at 8am\"._",
  ].join("\n");
}

/** A short card about one feature: what it does, what it reads, what it feeds, and how to ask. */
export function featureText(f: Feature): string {
  const { feeds, fedBy } = connections(f.key);
  const parts = [
    `${f.emoji} **${f.name}**`,
    f.what,
    `**Reads:** ${f.reads}`,
    feeds.length ? `**Shows up in:** ${feeds.map((x) => `${x.emoji} ${x.name}`).join(", ")}` : "",
    fedBy.length ? `**Uses what's collected by:** ${fedBy.map((x) => `${x.emoji} ${x.name}`).join(", ")}` : "",
    f.commands.length ? `**Commands:** ${f.commands.map((c) => `\`${c}\``).join(" ")}` : "",
    `**Or say:** ${f.say.map((s) => `“${s}”`).join(" · ")}`,
  ];
  return parts.filter(Boolean).join("\n");
}

// ───────────────────────── reading and checking calls ─────────────────────────

export function entryFor(call: Pick<CommandCall, "command" | "group" | "sub">): CatalogEntry | undefined {
  return CATALOG.find((e) => e.call.command === call.command && e.call.group === call.group && e.call.sub === call.sub);
}

/** "/printout now day:yesterday" or "/checkin time what:weight at:8am" → a call. Quoted values may hold spaces. */
export function parseCommandText(text: string): CommandCall | null {
  const s = text.trim().replace(/^`|`$/g, "");
  const m = s.match(/^\/([a-z]+)((?:\s+[a-z_]+(?!:))*)((?:\s+[a-z_]+:(?:"[^"]*"|\S+))*)\s*$/);
  if (!m) return null;
  const words = m[2]!.trim().split(/\s+/).filter(Boolean);
  const command = m[1]!;
  const candidates = CATALOG.filter((e) => e.call.command === command);
  if (!candidates.length) return null;
  let group: string | undefined;
  let sub: string | undefined;
  if (words.length === 2) [group, sub] = words;
  else if (words.length === 1) sub = words[0];
  else if (words.length > 2) return null;
  let e = entryFor({ command, group, sub });
  if (!e && words.length === 0) e = candidates.length === 1 ? candidates[0] : undefined;
  if (!e) return null;
  const options: Record<string, OptionValue> = {};
  for (const pair of m[3]!.matchAll(/([a-z_]+):("[^"]*"|\S+)/g)) {
    const raw = pair[2]!.replace(/^"|"$/g, "");
    const o = e.options.find((x) => x.name === pair[1]);
    if (!o) return null;
    options[o.name] = o.kind === "number" ? Number(raw) : o.kind === "yes/no" ? /^(true|yes|on)$/i.test(raw) : raw;
  }
  return { ...e.call, ...(Object.keys(options).length ? { options } : {}) };
}

export type Checked = { ok: true; call: CommandCall; entry: CatalogEntry } | { ok: false; why: string };

/**
 * Is this a call a person could have typed, with sensible values? Used before anything the AI suggests runs.
 * `resolveChannel` turns "#skin-track" or "skin-track" into a channel id; without it channel options are refused.
 */
export function validateCall(call: CommandCall, opts: { onlyChangeable?: boolean; resolveChannel?: (name: string) => string | null } = {}): Checked {
  const e = entryFor(call);
  if (!e) return { ok: false, why: `there's no ${describeCall({ command: call.command, group: call.group, sub: call.sub })} command` };
  if (opts.onlyChangeable && !e.changeable) return { ok: false, why: `${e.path} isn't a setting I change from words` };
  const given = call.options ?? {};
  const options: Record<string, OptionValue> = {};
  for (const [name, value] of Object.entries(given)) {
    const o = e.options.find((x) => x.name === name);
    if (!o) return { ok: false, why: `${e.path} has no ${name} option` };
    if (value === "" || value === null || value === undefined) continue;
    if (o.kind === "number") {
      const n = typeof value === "number" ? value : Number(value);
      if (!Number.isFinite(n)) return { ok: false, why: `${name} needs a number` };
      if ((o.min !== undefined && n < o.min) || (o.max !== undefined && n > o.max)) return { ok: false, why: `${name} must be between ${o.min ?? "…"} and ${o.max ?? "…"}` };
      options[name] = Math.round(n);
    } else if (o.kind === "yes/no") {
      options[name] = typeof value === "boolean" ? value : /^(true|yes|on|1)$/i.test(String(value));
    } else if (o.kind === "channel") {
      const raw = String(value);
      const id = /^\d{15,25}$/.test(raw) ? raw : (opts.resolveChannel?.(raw.replace(/^<#|>$/g, "").replace(/^#/, "")) ?? null);
      if (!id) return { ok: false, why: `I can't find a channel called ${raw}` };
      options[name] = id;
    } else if (o.kind === "file" || o.kind === "other") {
      return { ok: false, why: `${name} can't be filled in from words` };
    } else {
      const v = String(value).trim().slice(0, 200);
      if (o.choices && !o.choices.includes(v)) return { ok: false, why: `${name} must be one of ${o.choices.join(", ")}` };
      options[name] = v;
    }
  }
  const missing = e.options.find((o) => o.required && options[o.name] === undefined);
  if (missing) return { ok: false, why: `${e.path} needs ${missing.name}` };
  return { ok: true, call: { ...e.call, ...(Object.keys(options).length ? { options } : {}) }, entry: e };
}

/** A change, said the way a person would: "Ask your weight check-in at 8am". */
export function changeWords(call: CommandCall, channelName: (id: string) => string = (id) => `<#${id}>`): string {
  const o = call.options ?? {};
  const path = describeCall({ command: call.command, group: call.group, sub: call.sub });
  const what = String(o.what ?? o.name ?? "");
  switch (path) {
    case "/checkin on":
      return `Start your daily **${what}** check-in`;
    case "/checkin off":
      return `Stop your **${what}** check-in (what you logged stays)`;
    case "/checkin time":
      return `Ask your **${what}** check-in at **${o.at}**`;
    case "/checkin where":
      return `Log **${what}** in ${channelName(String(o.channel))}`;
    case "/checkin life on":
      return `Turn on the life system **${what}**`;
    case "/checkin life off":
      return `Turn off the life system **${what}**`;
    case "/checkin life checkins":
      return o.where === "off" ? "Stop life-system check-ins" : o.where === "dm" ? "Send life-system check-ins by DM" : "Post life-system check-ins in today's channel";
    case "/printout schedule":
      return o.every_day === "off" ? "Stop sending your paper every day" : `Send your paper every **${o.every_day}**`;
    case "/printout edition":
      return o.style === "daily" ? "Switch your paper to **Dodo Daily** (four pages)" : "Switch your paper to **Classic** (one sheet)";
    case "/printout exclude":
      return `Keep ${channelName(String(o.channel))} out of your paper`;
    case "/printout include":
      return `Let your paper read ${channelName(String(o.channel))} again`;
    case "/screentime on":
      return "Turn on screen time (evening reminder to send the screenshot)";
    case "/screentime off":
      return "Stop the screen time reminders (what's saved stays)";
    case "/screentime goal":
      return `Set your screen time goal to **${o.hours ?? 0}h${o.minutes ? ` ${o.minutes}m` : ""}** a day`;
    case "/games on":
      return "Turn on game time tracking";
    case "/games off":
      return "Stop game time tracking (what's saved stays)";
    case "/games limit":
      return Number(o.minutes) === 0 ? "Turn off the long-session DM" : `DM you after **${o.minutes} minutes** of one game`;
    case "/recap share":
      return o.include === "on" ? "Show screen and game time in your recap even where others can see it" : "Keep screen and game time out of recaps others can see";
    case "/recap channel":
      return `Post recaps in ${channelName(String(o.channel))}`;
    case "/birthdays add":
      return `Save **${o.name}**'s birthday: ${o.date}`;
    case "/calendar connect":
      return `Connect Google Calendar **${o.calendar_id}**`;
    case "/server tidy pin":
      return `Keep ${channelName(String(o.channel))} in its exact spot (never archived)`;
    case "/server tidy unpin":
      return `Let ${channelName(String(o.channel))} move with use again`;
    case "/server tidy settings": {
      const bits = [
        o.auto !== undefined ? (o.auto ? "tidy every Sunday by itself" : "no automatic Sunday tidy") : "",
        o.quiet_days !== undefined ? `archive after **${o.quiet_days}** quiet days` : "",
        o.check_new !== undefined ? (o.check_new ? "check each new channel for repeats" : "don't check new channels") : "",
      ].filter(Boolean);
      return `Server tidy: ${bits.join(", ") || "show the settings"}`;
    }
    case "/calendar board":
      return o.channel ? `Keep your live week board in ${channelName(String(o.channel))}` : "Make (or refresh) your live week board in #this-week";
    case "/server mode":
      return `Set ${channelName(String(o.channel ?? "this channel"))} to **${o.mode}**`;
    default:
      return `Run \`${describeCall(call)}\``;
  }
}
