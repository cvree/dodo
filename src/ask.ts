// Working out what someone means when they ask Dodo something, before anything is searched or run:
// do they want something done, one thing found, everything closely related, help with how the commands
// work together, or a setting changed? And what shape should the answer take: one line, a list, steps,
// a timeline, a comparison, a summary or just the links? Free word rules first; one quick AI look
// (that also suggests related search words and drafts any changes) when there's quota for it. Pure.

import type { Brain } from "./brain/brain.js";
import { parseJson } from "./brain/brain.js";
import { CATALOG, validateCall, type CatalogEntry } from "./catalog.js";
import type { CommandCall, OptionValue } from "./intents.js";

export const KINDS = ["do", "find", "explore", "about", "change", "wish", "chat"] as const;
export type AskKind = (typeof KINDS)[number];

export const SHAPES = ["short", "list", "steps", "timeline", "compare", "summary", "links"] as const;
export type AnswerShape = (typeof SHAPES)[number];

export interface Understanding {
  kind: AskKind;
  shape: AnswerShape;
  /** What it's about, in a few words ("skin routine", "the paper and check-ins"). */
  topic: string;
  /** Closely related words to search too ("skincare", "retinol", "acne"…). */
  related: string[];
  /** For "change": the settings to change, already checked against the real commands. */
  changes: CommandCall[];
  /** Changes asked for that no setting covers, said plainly ("put my gym days on the paper"). */
  wish: string;
  /** Where it came from, for tests and logs. */
  by: "rules" | "ai";
}

/** What asking Dodo gives back. Nothing in it has run yet: changes and "try" calls wait for a tap. */
export interface AskResult {
  kind: AskKind;
  shape: AnswerShape;
  text: string;
  /** Closely related posts and saves, beyond the direct answer. */
  related: { label: string; url: string }[];
  /** Settings to change, checked against the real commands. */
  changes: CommandCall[];
  /** Commands worth a one-tap button ("▶ /printout preview"). */
  tryCalls: CommandCall[];
  /** Links from channels not everyone where the answer shows can see: DM these to the asker. */
  privateLinks: string[];
}

// ───────────────────────── free rules ─────────────────────────

const FEATURE_WORDS =
  /\b(check-?ins?|habits?|paper|printout|print ?out|dodo daily|recap|timeline|screen ?time|game ?time|games|macros?|saves|instagram|birthdays?|calendar|reminders?|life systems?|charts?|server|tidy|modes?|commands?|dodo)\b|\/[a-z]+\b/;
const ABOUT =
  /\b(commands?|interact|interacts|work together|works with|work with|connect(ed|s)?( to| with)?|feeds?|fit together|relate|related to each other|difference between|which command|what command|what does \/?[a-z]+( [a-z]+)? do|how does \/?[a-z]+|how do (the |my )?[a-z -]+ (and|&) [a-z -]+|what can (the |my )?[a-z -]+ do|what (do|does) .* (use|read)|where does .* come from)\b/;
const CHANGE =
  /^(change|move|make|set|switch|turn|stop|start|update|edit|send|put|have|ask me|let|use|give|deliver|post|pause|resume|enable|disable)\b|\b(instead|from now on|every (morning|evening|day|night)|at \d{1,2}(:\d{2})?\s*(am|pm)?|to \d{1,2}(:\d{2})?\s*(am|pm)|limit|goal)\b/;
const EXPLORE =
  /\b(everything|anything|all (of )?(my |the )?(stuff|things|notes|posts|saves)?\s*(about|on|related|with|like)|all (about|related)|related|similar|close(ly)? related|more like|anything like|connected to|around the topic|dig up|deep dive|whole picture|everything i'?ve? (saved|posted|said|got))\b/;
const FIND = /^(what|when|where|who|which|did i|have i|do i|find|search|look|show|whats|what's|where's|wheres|is there|was there|any)\b/;

/** The shape the words ask for, if they say. */
export function shapeIn(t: string): AnswerShape | null {
  if (/\b(compare|comparison|difference|vs\.?|versus|better|which (one|is better))\b/.test(t)) return "compare";
  if (/\b(steps?|how (do|can|should) i|walk me|set ?up|step by step|instructions)\b/.test(t)) return "steps";
  if (/\b(timeline|over time|history|when did|in order|chronolog|since|progress)\b/.test(t)) return "timeline";
  if (/\b(summar(y|ize|ise)|overview|tl;?dr|gist|sum up|big picture|whole picture)\b/.test(t)) return "summary";
  if (/\b(links?|urls?|the post|the message|where('?s| is) (that|the)|jump to)\b/.test(t)) return "links";
  if (/\b(list|all|every|each|everything|which ones|what are)\b/.test(t)) return "list";
  return null;
}

/** A first guess with no AI. `sure` is false when the AI should take a look. */
export function guessKind(text: string): { kind: AskKind; shape: AnswerShape; sure: boolean } {
  const t = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  const shape = shapeIn(t);
  const aboutDodo = FEATURE_WORDS.test(t);
  if (/^(how do (the )?(commands|features|things) (connect|fit|work)|show me (the|how everything) (map|connects)|map( of)? (dodo|commands|features)|how does (it all|everything) (connect|fit|work together))\b/.test(t)) {
    return { kind: "about", shape: "summary", sure: true };
  }
  if (ABOUT.test(t) && aboutDodo) return { kind: "about", shape: shape ?? "short", sure: /\b(interact|work together|connect|feeds?|difference between|which command)\b/.test(t) };
  if (CHANGE.test(t) && aboutDodo && !/^(what|when|where|who|why|how)\b/.test(t)) return { kind: "change", shape: "list", sure: false };
  if (EXPLORE.test(t)) return { kind: "explore", shape: shape ?? "list", sure: false };
  if (FIND.test(t) || /\?$/.test(t)) return { kind: "find", shape: shape ?? "short", sure: false };
  return { kind: "chat", shape: shape ?? "short", sure: false };
}

// ───────────────────────── the AI look ─────────────────────────

export const UNDERSTAND_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: [...KINDS] },
    shape: { type: "string", enum: [...SHAPES] },
    topic: { type: "string", description: "what it's about, 2-6 words" },
    related: { type: "array", items: { type: "string" }, description: "up to 8 closely related search words or short phrases, not repeating the question's own words" },
    changes: {
      type: "array",
      description: "only for kind=change: the settings to change, in order",
      items: {
        type: "object",
        properties: {
          path: { type: "string", description: "one of the settings, exactly as listed, like /checkin time" },
          options: { type: "array", items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] } },
        },
        required: ["path", "options"],
      },
    },
    wish: { type: "string", description: "for kind=wish, or a change no setting covers: the change in plain words; else empty" },
  },
  required: ["kind", "shape", "topic", "related", "changes", "wish"],
};

export interface AskContext {
  /** The asker's check-in ids/names ("weight", "sleep"…). */
  checkins?: string[];
  /** Channel names the asker can see, for "log weight in #skin-track". */
  channels?: string[];
  /** Life system names. */
  systems?: string[];
  timeZone?: string;
}

function settingLine(e: CatalogEntry): string {
  const opts = e.options.map((o) => `${o.name}${o.required ? "" : "?"}${o.choices ? `=${o.choices.join("|")}` : o.kind === "number" ? `=${o.min ?? 0}-${o.max ?? ""}` : o.kind === "channel" ? "=#channel" : ""}`);
  return `${e.path} ${opts.join(" ")} — ${e.description}`;
}

export function understandPrompt(text: string, ctx: AskContext = {}): string {
  const settings = CATALOG.filter((e) => e.changeable).map(settingLine).join("\n");
  const extra = [
    ctx.checkins?.length ? `Their check-ins (use these ids for what=): ${ctx.checkins.slice(0, 40).join(", ")}` : "",
    ctx.systems?.length ? `Their life systems (name=): ${ctx.systems.slice(0, 60).join(", ")}` : "",
    ctx.channels?.length ? `Channels: ${ctx.channels.slice(0, 80).map((c) => "#" + c).join(" ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return `Someone wrote this to Dodo, their Discord assistant that saves and sorts what they post, runs daily check-ins, makes a printable paper, a weekly recap, screen and game time, Instagram saves, birthdays and calendar.
Work out what they mean and what kind of answer they want.

kind:
- do: run one feature now (print the paper, show game time…)
- find: look up one specific thing they saved or posted, or a fact from it
- explore: they want everything closely related to a topic, not one item
- about: a question about Dodo itself: what a command does, how features or commands interact, what feeds what, how to use something
- change: change how a feature behaves for them (times, on/off, where it posts, limits, edition…), using the settings below. Several changes are fine.
- wish: they want Dodo to behave in a way no setting below covers (that needs a code change)
- chat: small talk or anything else

shape (how to answer): short = one or two lines; list = bullets; steps = numbered steps; timeline = in date order; compare = side by side; summary = short overview; links = mostly links to the posts.

Settings (for changes; option values are text, times like 8am):
${settings}
${extra ? `\n${extra}\n` : ""}
Rules: put a change in changes only if a setting above clearly does it, with every required option filled; otherwise describe it in wish. "related" should widen the search the way a thoughtful friend would (synonyms, parts, brands, people, places), for find and explore.

Message: ${JSON.stringify(text.slice(0, 500))}`;
}

interface RawUnderstanding {
  kind?: string;
  shape?: string;
  topic?: string;
  related?: string[];
  changes?: { path?: string; options?: { name?: string; value?: string }[] }[];
  wish?: string;
}

/** Turn the AI's reply into an Understanding, keeping only changes that are real settings with sane values. */
export function fromAi(raw: RawUnderstanding, resolveChannel?: (name: string) => string | null): { u: Omit<Understanding, "by">; refused: string[] } {
  const kind = (KINDS as readonly string[]).includes(raw.kind ?? "") ? (raw.kind as AskKind) : "find";
  const shape = (SHAPES as readonly string[]).includes(raw.shape ?? "") ? (raw.shape as AnswerShape) : "short";
  const related = [...new Set((raw.related ?? []).map((r) => String(r).trim().toLowerCase()).filter((r) => r.length >= 2 && r.length <= 40))].slice(0, 8);
  const changes: CommandCall[] = [];
  const refused: string[] = [];
  for (const c of raw.changes ?? []) {
    const e = CATALOG.find((x) => x.path === (c.path ?? "").trim());
    if (!e) {
      if (c.path) refused.push(`${c.path} isn't a setting`);
      continue;
    }
    const options: Record<string, OptionValue> = {};
    for (const o of c.options ?? []) if (o.name && o.value !== undefined && o.value !== "") options[o.name] = String(o.value);
    const checked = validateCall({ ...e.call, options }, { onlyChangeable: true, resolveChannel });
    if (checked.ok) changes.push(checked.call);
    else refused.push(checked.why);
  }
  let finalKind: AskKind = kind;
  if (kind === "change" && !changes.length) finalKind = raw.wish ? "wish" : "about";
  return { u: { kind: finalKind, shape, topic: (raw.topic ?? "").slice(0, 80), related, changes, wish: (raw.wish ?? "").slice(0, 300) }, refused };
}

/**
 * What the words mean. Uses the AI when it's worth it and there's quota (`useAi`); otherwise the free guess.
 * Never throws: a failed AI look falls back to the guess.
 */
export async function understand(
  brain: Brain,
  text: string,
  ctx: AskContext & { useAi?: boolean; resolveChannel?: (name: string) => string | null } = {},
): Promise<Understanding & { refused: string[] }> {
  const guess = guessKind(text);
  const plain: Understanding & { refused: string[] } = { kind: guess.kind, shape: guess.shape, topic: "", related: [], changes: [], wish: "", by: "rules", refused: [] };
  if (guess.sure || ctx.useAi === false) return plain;
  try {
    const reply = await brain.generate({ tier: "fast", input: understandPrompt(text, ctx), json: UNDERSTAND_SCHEMA });
    const { u, refused } = fromAi(parseJson<RawUnderstanding>(reply), ctx.resolveChannel);
    // The rules are confident about Dodo-questions; don't let the AI turn "how do X and Y interact" into a search.
    return { ...u, kind: guess.kind === "about" && u.kind === "find" ? "about" : u.kind, by: "ai", refused };
  } catch {
    return plain;
  }
}

// ───────────────────────── shaping answers ─────────────────────────

/** How to write the answer, for the answering prompt. */
export function shapeRule(shape: AnswerShape): string {
  switch (shape) {
    case "list":
      return "Answer as a short bulleted list, one item per line, most useful first.";
    case "steps":
      return "Answer as numbered steps, one action per step.";
    case "timeline":
      return "Answer in date order, oldest first, each line starting with its date.";
    case "compare":
      return "Compare side by side: one line per thing, then one line on which fits better and why.";
    case "summary":
      return "Give a short overview in 2-4 sentences, then the 2-3 most useful specifics.";
    case "links":
      return "Keep words minimal: one short line per match with its citation, so the links do the work.";
    default:
      return "Answer in one or two lines.";
  }
}

/** Words to search for besides the question's own: the AI's related words, minus anything already asked. */
export function relatedQuery(question: string, related: string[]): string {
  const asked = new Set(question.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const words = related
    .flatMap((r) => r.toLowerCase().split(/[^a-z0-9]+/))
    .filter((w) => w.length >= 3 && !asked.has(w));
  return [...new Set(words)]
    .slice(0, 12)
    .map((w) => `"${w}"*`)
    .join(" OR ");
}

// ───────────────────────── questions about Dodo itself ─────────────────────────

export const ABOUT_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string", description: "the answer, in Discord markdown, under 1400 characters" },
    try: { type: "array", items: { type: "string" }, description: "up to 3 commands worth a one-tap button, typed exactly like /printout preview or /checkin time what:weight at:8am" },
  },
  required: ["text", "try"],
};

export function aboutPrompt(question: string, catalog: string, state: string, shape: AnswerShape): string {
  return `You are Dodo, a Discord assistant, answering a question about how you work. Use ONLY the reference below; if it doesn't say, say you're not sure rather than guess.
Explain how commands and features interact when asked (what feeds what, what reads what), name the commands in backticks, and give the plain words that work too. If a setting would do what they seem to want, say so and put the command in "try". Talk to them as "you". ${shapeRule(shape)}

${catalog}

What this person has set up right now:
${state || "(unknown)"}

Question: ${JSON.stringify(question.slice(0, 500))}`;
}

// ───────────────────────── wishes (changes that need new code) ─────────────────────────

export interface Wish {
  at: number;
  user: string;
  text: string;
}

/** Add a wish, keeping the newest 50 and skipping a repeat of the last one. */
export function addWish(list: Wish[], wish: Wish): Wish[] {
  const last = list[list.length - 1];
  if (last && last.user === wish.user && last.text.toLowerCase() === wish.text.toLowerCase()) return list;
  return [...list, wish].slice(-50);
}

export const WISHLIST_WORDS = /^(my |the |show (me )?(my |the )?)?(wish ?list|wishes|feature requests?|what (have i|did i) (asked|ask) (you )?(for|to (change|add)))$/;
