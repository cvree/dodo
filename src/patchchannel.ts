// #patch-notes: after every update that goes live (the 5-minute update timer or a hand-run deploy/update.sh, both
// restart Dodo), post the MS Paint drawing of what changed plus the list in words. Made once by itself; delete it
// and it stays gone until `/server patchnotes`. Read-only for people so it stays a clean log. The drawing is in
// patchnotes.ts.
import { AttachmentBuilder, ChannelType, PermissionFlagsBits, type ChatInputCommandInteraction, type Client, type Guild, type TextChannel } from "discord.js";
import type { Store } from "./db.js";
import { buildNotes, notesText, patchPng, type PatchNotes } from "./patchnotes.js";
import { changesSince, readVersion } from "./version.js";

export const PATCH_CHANNEL = "patch-notes";

function log(...args: unknown[]): void {
  console.log(new Date().toISOString(), "[patch notes]", ...args);
}

export class PatchChannel {
  constructor(
    private client: () => Client,
    private store: Store,
    private timeZone: string,
    /** A channel to sit next to when #patch-notes is made (#server-guide, #welcome-to-dodo…). */
    private nearChannel: (guildId: string) => string | null,
  ) {}

  /** The channel, or null when there isn't one (never made, or taken away). */
  channel(guild: Guild): TextChannel | null {
    const saved = this.store.getState(`patch-chan:${guild.id}`);
    if (!saved || saved === "off") return null;
    const ch = guild.channels.cache.get(saved);
    return ch?.type === ChannelType.GuildText ? ch : null;
  }

  /** Make #patch-notes (or use the channel given, or one already called that). Everyone can read; only Dodo posts. */
  async setUp(guild: Guild, where?: TextChannel): Promise<TextChannel | null> {
    let ch: TextChannel | null = where ?? this.channel(guild);
    ch ??= guild.channels.cache.find((c): c is TextChannel => c.type === ChannelType.GuildText && c.name === PATCH_CHANNEL) ?? null;
    if (!ch) {
      const me = guild.members.me;
      if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) return null;
      const near = this.nearChannel(guild.id);
      const parent = near ? (guild.channels.cache.get(near) as TextChannel | undefined)?.parentId : null;
      ch = await guild.channels.create({
        name: PATCH_CHANNEL,
        type: ChannelType.GuildText,
        parent: parent ?? undefined,
        topic: "🎨 What changed in Dodo, drawn in MS Paint. A new drawing every time an update goes live.",
        permissionOverwrites: [
          { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads] },
          { id: me.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory] },
        ],
        reason: "Dodo: patch notes",
      });
      log(`Made #${ch.name} in ${guild.name}`);
    }
    // Dodo's own posts: nothing here to file or search.
    this.store.upsertChannel(ch.id, guild.id, ch.name, "off");
    this.store.setChannelMode(ch.id, "off");
    this.store.setState(`patch-chan:${guild.id}`, ch.id);
    return ch;
  }

  /** The channel to post in: made the first time, null once it was deleted (or Dodo can't make channels). */
  private async target(guild: Guild): Promise<TextChannel | null> {
    const saved = this.store.getState(`patch-chan:${guild.id}`);
    if (saved === "off") return null;
    if (saved && !guild.channels.cache.has(saved)) {
      log(`#${PATCH_CHANNEL} is gone in ${guild.name}; not making it again`);
      this.store.setState(`patch-chan:${guild.id}`, "off");
      return null;
    }
    const ch = await this.setUp(guild).catch((e) => (log("couldn't make the channel", e), null));
    if (!ch && !saved) this.store.setState(`patch-chan:${guild.id}`, "off");
    return ch;
  }

  async post(ch: TextChannel, notes: PatchNotes): Promise<void> {
    const file = new AttachmentBuilder(patchPng(notes, this.timeZone), { name: `patch-notes-${notes.sha}.png`, description: "What changed in Dodo, drawn in MS Paint" });
    await ch.send({ content: notesText(notes, this.timeZone), files: [file], allowedMentions: { parse: [] } });
  }

  /**
   * After a restart onto a new version: post its notes in every server, once per version.
   * `prev` is the version that ran before this one (null on a brand-new install: nothing to compare, nothing posted).
   */
  async announce(prev: string | null, changes: string[]): Promise<void> {
    const cur = readVersion();
    if (!cur || !prev || prev === cur.sha) return;
    const notes = buildNotes(cur.sha, changes.length ? changes : [cur.title]);
    for (const guild of this.client().guilds.cache.values()) {
      const key = `patch-posted:${guild.id}`;
      if (this.store.getState(key) === cur.sha) continue;
      const ch = await this.target(guild);
      if (!ch) continue;
      await this.post(ch, notes).catch((e) => log("couldn't post", e));
      this.store.setState(key, cur.sha);
      this.store.setState(`patch-last:${guild.id}`, JSON.stringify({ from: prev, to: cur.sha }));
    }
  }

  /** `/server patchnotes [channel]`: make or move the channel, then post the latest notes there again. */
  async runCommand(i: ChatInputCommandInteraction): Promise<void> {
    const guild = i.guild!;
    await i.deferReply({ ephemeral: true });
    const where = i.options.getChannel("channel") as TextChannel | null;
    const ch = await this.setUp(guild, where ?? undefined).catch((e) => (log("set up error", e), null));
    if (!ch) return void (await i.editReply("I couldn't make the channel. Give my role **Manage Channels** in Server Settings → Roles."));
    const cur = readVersion();
    if (!cur) return void (await i.editReply(`📌 <#${ch.id}> is set. I can't tell which version I'm running here (not a git checkout), so the next update's drawing goes there.`));
    const last = this.store.getState(`patch-last:${guild.id}`);
    const range = last ? (JSON.parse(last) as { from: string; to: string }) : null;
    const changes = range?.to === cur.sha ? changesSince(range.from, cur.sha) : [];
    await this.post(ch, buildNotes(cur.sha, changes.length ? changes : [cur.title]));
    this.store.setState(`patch-posted:${guild.id}`, cur.sha);
    await i.editReply(`🎨 Posted the latest patch notes in <#${ch.id}>. Every update from now on gets its own drawing there.`);
  }
}
