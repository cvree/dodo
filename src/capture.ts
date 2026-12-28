// Runs a command for an AI app (through the connector) with no Discord message or tap behind it.
// Everything the handler replies is collected, so the app gets Dodo's answer as text. Replies
// that carry buttons, menus or files can't be used from a chat app, so they're also kept to be
// sent to the owner's Discord DMs. (surface.ts's collectCommand keeps text only, which suits
// settings changes; features like the paper or a chart hand back files, so run_dodo uses this.)

import type { ChatInputCommandInteraction, CommandInteractionOptionResolver, Guild, GuildMember, TextBasedChannel } from "discord.js";
import { NeedsTap } from "./surface.js";

type Payload = string | (Record<string, unknown> & { content?: string; embeds?: unknown[]; components?: unknown[]; files?: unknown[] });

export interface Captured {
  /** Every reply, in order, as plain text. */
  texts: string[];
  /** Replies with buttons, menus or files: worth forwarding to the owner's DMs. */
  rich: Payload[];
}

/** A reply as plain text: the message, then each embed's title, text and fields, then file names. */
export function payloadText(o: Payload): string {
  if (typeof o === "string") return o;
  const parts: string[] = [];
  if (typeof o.content === "string" && o.content) parts.push(o.content);
  for (const e of (o.embeds ?? []) as any[]) {
    const d = typeof e?.toJSON === "function" ? e.toJSON() : e?.data ?? e;
    if (!d) continue;
    if (d.title) parts.push(`**${d.title}**`);
    if (d.description) parts.push(d.description);
    for (const f of d.fields ?? []) parts.push(`${f.name}: ${f.value}`);
    if (d.footer?.text) parts.push(d.footer.text);
  }
  const files = ((o.files ?? []) as any[]).map((f) => f?.name ?? f?.attachment?.name ?? "file").filter(Boolean);
  if (files.length) parts.push(`(attached: ${files.join(", ")})`);
  const buttons = ((o.components ?? []) as any[]).flatMap((row) => {
    const r = typeof row?.toJSON === "function" ? row.toJSON() : row;
    return ((r?.components ?? []) as any[]).map((c) => c.label).filter(Boolean);
  });
  if (buttons.length) parts.push(`(buttons: ${buttons.join(" · ")})`);
  return parts.join("\n");
}

const isRich = (o: Payload) => typeof o !== "string" && Boolean((o.components as unknown[] | undefined)?.length || (o.files as unknown[] | undefined)?.length);

/**
 * An interaction-shaped object for `name`, acting as `member` in `guild`. Its "channel" is the
 * owner's DM channel (so a handler that posts there reaches the owner), and every reply lands in `out`.
 */
export function captureCommand(
  guild: Guild,
  member: GuildMember,
  name: string,
  options: CommandInteractionOptionResolver,
  dm: TextBasedChannel | null,
  out: Captured,
): ChatInputCommandInteraction {
  const keep = (o: Payload) => {
    const t = payloadText(o);
    if (t) out.texts.push(t);
    if (isRich(o)) out.rich.push(o);
    return { id: `cap-${out.texts.length}`, edit: async (n: Payload) => keep(n), delete: async () => {} };
  };
  const surface = {
    commandName: name,
    options,
    user: member.user,
    member,
    memberPermissions: member.permissions,
    guild,
    guildId: guild.id,
    channel: dm,
    channelId: dm?.id ?? null,
    client: guild.client,
    id: `connector-${Date.now()}`,
    createdTimestamp: Date.now(),
    locale: "en-US",
    deferred: false,
    replied: false,
    inGuild: () => true,
    inCachedGuild: () => true,
    isRepliable: () => true,
    isCommand: () => true,
    isChatInputCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    isMessageComponent: () => false,
    isAutocomplete: () => false,
    async reply(o: Payload) {
      surface.replied = true;
      return keep(o);
    },
    async deferReply() {
      surface.deferred = true;
    },
    async editReply(o: Payload) {
      surface.replied = true;
      return keep(o);
    },
    async followUp(o: Payload) {
      return keep(o);
    },
    async fetchReply() {
      return null;
    },
    async deleteReply() {},
    async showModal() {
      throw new NeedsTap();
    },
  };
  return surface as unknown as ChatInputCommandInteraction;
}
