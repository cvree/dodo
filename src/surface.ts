// Lets one command handler serve every way of asking: the slash command itself, a /dodo
// button, a "▶ Do it" tap, or plain words in a DM. Each becomes something shaped like the
// ChatInputCommandInteraction the handlers already take.

import {
  ApplicationCommandOptionType,
  CommandInteractionOptionResolver,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type Message,
  type MessageCreateOptions,
  type MessageEditOptions,
} from "discord.js";
import type { CommandCall, OptionValue } from "./intents.js";

/** Thrown when a handler wants to open a form, which only a real tap can do. */
export class NeedsTap extends Error {
  constructor() {
    super("needs a tap");
  }
}

/** The options a handler reads, built from a call as if Discord had sent them. */
export function optionsFor(call: CommandCall, guild: Guild): CommandInteractionOptionResolver {
  const leaf = Object.entries(call.options ?? {}).map(([name, value]) => option(name, value, guild));
  let data: unknown[] = leaf;
  if (call.sub) data = [{ name: call.sub, type: ApplicationCommandOptionType.Subcommand, options: leaf }];
  if (call.group) data = [{ name: call.group, type: ApplicationCommandOptionType.SubcommandGroup, options: data }];
  // The resolver only reads plain option objects; its constructor isn't in discord.js's public types.
  const Resolver = CommandInteractionOptionResolver as unknown as new (client: unknown, options: unknown[], resolved: unknown) => CommandInteractionOptionResolver;
  return new Resolver(guild.client, data, null);
}

function option(name: string, value: OptionValue, guild: Guild) {
  if (typeof value === "boolean") return { name, type: ApplicationCommandOptionType.Boolean, value };
  if (typeof value === "number") return { name, type: ApplicationCommandOptionType.Integer, value };
  const channel = /^<#(\d+)>$/.exec(value)?.[1];
  if (channel) return { name, type: ApplicationCommandOptionType.Channel, value: channel, channel: guild.channels.cache.get(channel) ?? null };
  return { name, type: ApplicationCommandOptionType.String, value };
}

/**
 * The same interaction under another command name (and, for a button, with the call's options),
 * in the given server. A button tapped in a DM has no server of its own, so it borrows this one.
 */
export function asCommand<T extends ChatInputCommandInteraction | ButtonInteraction>(
  i: T,
  name: string,
  extra: { guild?: Guild; member?: GuildMember | null; options?: CommandInteractionOptionResolver } = {},
): ChatInputCommandInteraction {
  const over: Record<string | symbol, unknown> = { commandName: name };
  if (extra.options) over.options = extra.options;
  if (extra.guild && !i.guild) {
    over.guild = extra.guild;
    over.guildId = extra.guild.id;
    over.inGuild = () => true;
    if (extra.member) {
      over.member = extra.member;
      over.memberPermissions = extra.member.permissions;
    }
  }
  return new Proxy(i, {
    get(target, key) {
      if (key in over) return over[key];
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as unknown as ChatInputCommandInteraction;
}

type Payload = string | (Record<string, unknown> & { content?: string });

function sendable(o: Payload): MessageCreateOptions {
  if (typeof o === "string") return { content: o, allowedMentions: { parse: [], repliedUser: false } };
  const { ephemeral: _e, flags: _f, fetchReply: _r, withResponse: _w, ...rest } = o;
  return { allowedMentions: { parse: [], repliedUser: false }, ...rest } as MessageCreateOptions;
}

/**
 * A command run from plain words in a place only the asker can see (a DM, or a channel that's
 * just theirs). Replies go back to the message instead of to an interaction.
 */
export function messageCommand(m: Message, guild: Guild, member: GuildMember, name: string, options: CommandInteractionOptionResolver): ChatInputCommandInteraction {
  let last: Message | null = null;
  const surface = {
    commandName: name,
    options,
    user: m.author,
    member,
    memberPermissions: member.permissions,
    guild,
    guildId: guild.id,
    channel: m.channel,
    channelId: m.channelId,
    client: m.client,
    id: m.id,
    createdTimestamp: m.createdTimestamp,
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
      last = await m.reply(sendable(o));
      surface.replied = true;
      return last;
    },
    async deferReply() {
      surface.deferred = true;
      if ("sendTyping" in m.channel) await m.channel.sendTyping().catch(() => {});
    },
    async editReply(o: Payload) {
      if (last) return (last = await last.edit(sendable(o) as MessageEditOptions));
      return surface.reply(o);
    },
    async followUp(o: Payload) {
      return "send" in m.channel ? m.channel.send(sendable(o)) : surface.reply(o);
    },
    async fetchReply() {
      return last;
    },
    async deleteReply() {
      await last?.delete().catch(() => {});
    },
    async showModal() {
      throw new NeedsTap();
    },
  };
  return surface as unknown as ChatInputCommandInteraction;
}

/** The words of a reply, whatever shape the handler sent it in (text, embeds, a file). */
export function payloadText(o: Payload): string {
  if (typeof o === "string") return o;
  const parts: string[] = [];
  if (o.content) parts.push(String(o.content));
  for (const e of (o.embeds as { title?: string; description?: string; data?: { title?: string; description?: string } }[] | undefined) ?? []) {
    const d = e.data ?? e;
    parts.push([d.title, d.description].filter(Boolean).join("\n"));
  }
  if (!parts.length && Array.isArray(o.files) && o.files.length) parts.push("(sent a file)");
  return parts.join("\n").trim();
}

/**
 * A command run with nobody watching a Discord reply: a change made from a confirm card, or by a connected
 * assistant. Every reply is kept as text, in order, and `done()` returns it. Forms throw NeedsTap.
 */
export function collectCommand(guild: Guild, member: GuildMember, name: string, options: CommandInteractionOptionResolver, channelId: string | null = null): { interaction: ChatInputCommandInteraction; done: () => string } {
  const out: string[] = [];
  let lastIndex = -1;
  const keep = (o: Payload) => {
    out.push(payloadText(o));
    lastIndex = out.length - 1;
    return { id: `collected-${lastIndex}`, edit: async (p: Payload) => void (out[lastIndex] = payloadText(p)) };
  };
  const channel = channelId ? (guild.channels.cache.get(channelId) ?? null) : null;
  const surface = {
    commandName: name,
    options,
    user: member.user,
    member,
    memberPermissions: member.permissions,
    guild,
    guildId: guild.id,
    channel,
    channelId,
    client: guild.client,
    id: `collect-${Date.now()}`,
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
      if (lastIndex >= 0) out[lastIndex] = payloadText(o);
      else keep(o);
      return { id: `collected-${lastIndex}` };
    },
    async followUp(o: Payload) {
      return keep(o);
    },
    async fetchReply() {
      return { id: `collected-${lastIndex}` };
    },
    async deleteReply() {
      if (lastIndex >= 0) out[lastIndex] = "";
    },
    async showModal() {
      throw new NeedsTap();
    },
  };
  return { interaction: surface as unknown as ChatInputCommandInteraction, done: () => out.filter(Boolean).join("\n").trim() };
}

/**
 * One of several commands run from a single tap (a "Do all" on a change card). The tap's own reply is
 * already used, so each command's replies arrive as private follow-ups, buttons and all.
 */
export function followUpCommand(i: ButtonInteraction, guild: Guild, member: GuildMember, name: string, options: CommandInteractionOptionResolver): ChatInputCommandInteraction {
  let last: Message | null = null;
  const priv = (o: Payload) => {
    const base = typeof o === "string" ? { content: o } : o;
    const { ephemeral: _e, fetchReply: _r, withResponse: _w, ...rest } = base as Record<string, unknown>;
    return { allowedMentions: { parse: [] }, ...rest, ephemeral: true } as Parameters<ButtonInteraction["followUp"]>[0] & object;
  };
  const over: Record<string | symbol, unknown> = {
    commandName: name,
    options,
    guild,
    guildId: guild.id,
    member,
    memberPermissions: member.permissions,
    inGuild: () => true,
    deferred: false,
    replied: false,
    isButton: () => false,
    isChatInputCommand: () => true,
    isMessageComponent: () => false,
    async reply(o: Payload) {
      last = (await i.followUp(priv(o))) as Message;
      over.replied = true;
      return last;
    },
    async deferReply() {
      over.deferred = true;
    },
    async editReply(o: Payload) {
      if (last) return (last = (await i.webhook.editMessage(last, priv(o) as never)) as Message);
      last = (await i.followUp(priv(o))) as Message;
      over.replied = true;
      return last;
    },
    async followUp(o: Payload) {
      return i.followUp(priv(o));
    },
    async fetchReply() {
      return last;
    },
    async deleteReply() {
      if (last) await i.webhook.deleteMessage(last).catch(() => {});
    },
    async showModal() {
      throw new NeedsTap();
    },
  };
  return new Proxy(i, {
    get(target, key) {
      if (key in over) return over[key];
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  }) as unknown as ChatInputCommandInteraction;
}
