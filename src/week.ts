// The live week board: one picture of Monday to Sunday with everything Dodo knows has a day this week
// (calendar events, plans you wrote, reminders, birthdays, forms, weekly habits) and an "Every day" strip
// for daily check-ins and habits with a dot for each day they got done. No streaks: just "x/7 this week".
// Pure: gathering is done by weekboard.ts, this turns the pieces into a board, a picture and a message.
import { Resvg } from "@resvg/resvg-js";
import { resvgFonts } from "./fonts.js";
import { addDays, weekdayOf } from "./life/schedule.js";
import { nextRepeat, type Repeat } from "./time.js";

export type ItemKind = "event" | "plan" | "reminder" | "birthday" | "form" | "habit" | "dodo";

/** One thing on one day. */
export interface DayItem {
  key: string;
  day: string;
  /** Exact moment, when it has a time. */
  at: number | null;
  text: string;
  kind: ItemKind;
  /** Whose it is (a first name), when more than one person shares the board. */
  who?: string;
  /** Checked off: a reminder that went out, a habit logged, a plan marked done. */
  done?: boolean;
}

/** One row of the "Every day" strip: something that repeats daily, with which days got done. */
export interface Track {
  key: string;
  label: string;
  emoji: string;
  /** "HH:MM" local, when it has a time. */
  time: string | null;
  kind: "checkin" | "habit" | "reminder";
  who?: string;
  /** Days it applies to (all seven, or Monday to Friday for weekday reminders). */
  on: string[];
  /** Days it got done. */
  done: string[];
}

export interface Board {
  /** Monday. */
  start: string;
  today: string;
  days: string[];
  items: DayItem[];
  tracks: Track[];
}

export const KIND_LABEL: Record<ItemKind, string> = {
  event: "Calendar",
  plan: "Plan",
  reminder: "Reminder",
  birthday: "Birthday",
  form: "Form",
  habit: "Habit",
  dodo: "Dodo",
};

export const KIND_EMOJI: Record<ItemKind, string> = {
  event: "📅",
  plan: "📌",
  reminder: "⏰",
  birthday: "🎂",
  form: "📝",
  habit: "✨",
  dodo: "🦤",
};

// Dodo's colours: orange, navy, yellow, plus one calm colour per kind.
const KIND_COLOR: Record<ItemKind, string> = {
  event: "#3d7bff",
  plan: "#FF6F3C",
  reminder: "#f5a000",
  birthday: "#ff4fa3",
  form: "#9b5cff",
  habit: "#1fbf8f",
  dodo: "#7a8299",
};
const NAVY = "#1B2236";
const ORANGE = "#FF6F3C";
const YELLOW = "#FFD15C";

// ───────────────────────── week math ─────────────────────────

/** The Monday on or before this day. */
export function weekStart(day: string): string {
  return addDays(day, -((weekdayOf(day) + 6) % 7));
}

export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, k) => addDays(start, k));
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Mon 28" */
export function dayShort(day: string): string {
  return `${WD[weekdayOf(day)]} ${Number(day.slice(8))}`;
}

/** "Dec 28 – Jan 3" */
export function weekRange(start: string): string {
  const end = addDays(start, 6);
  const a = `${MON[Number(start.slice(5, 7)) - 1]} ${Number(start.slice(8))}`;
  const b = start.slice(5, 7) === end.slice(5, 7) ? `${Number(end.slice(8))}` : `${MON[Number(end.slice(5, 7)) - 1]} ${Number(end.slice(8))}`;
  return `${a} – ${b}`;
}

/** "9 AM", "3:30 PM" from "HH:MM". */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
}

/** "HH:MM" of a moment in a time zone. */
export function hhmmOf(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
}

/** Local date of a moment. */
export function dayOf(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/**
 * Every time a repeating reminder lands inside [from, to). Its stored time is the next one due, so weekly ones are
 * walked back too (last Tuesday's still belongs on this week's board, sent). Daily and weekday ones go to the strip.
 */
export function reminderTimes(dueAt: number, repeat: Repeat | null, from: number, to: number): number[] {
  if (!repeat) return dueAt >= from && dueAt < to ? [dueAt] : [];
  const out: number[] = [];
  if (repeat === "weekly") {
    for (let t = dueAt - 7 * 86_400_000; t >= from; t -= 7 * 86_400_000) if (t < to) out.push(t);
  }
  let t = dueAt;
  for (let i = 0; i < 400 && t < to; i++) {
    if (t >= from) out.push(t);
    t = nextRepeat(t, repeat);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** Has this item's moment passed? All-day items pass when their day does. */
export function isPast(item: DayItem, today: string, now: number): boolean {
  if (item.day < today) return true;
  if (item.day > today) return false;
  return item.at !== null && item.at < now;
}

export function sortItems(items: DayItem[]): DayItem[] {
  // All-day things (birthdays, all-day events) first, then by time.
  return [...items].sort((a, b) => a.day.localeCompare(b.day) || (a.at === null ? -1 : 0) - (b.at === null ? -1 : 0) || (a.at ?? 0) - (b.at ?? 0) || a.text.localeCompare(b.text));
}

/** The next thing still ahead this week. */
export function nextUp(board: Board, now: number): DayItem | null {
  return sortItems(board.items).find((i) => i.at !== null && i.at > now && !i.done) ?? null;
}

/**
 * What changes the board: everything shown, plus which items have passed (so it repaints as the day goes,
 * not every minute). Same signature = nothing to edit.
 */
export function boardSignature(board: Board, now: number): string {
  return JSON.stringify({
    s: board.start,
    t: board.today,
    i: sortItems(board.items).map((i) => [i.key, i.day, i.at, i.text, i.who ?? "", i.done ? 1 : 0, isPast(i, board.today, now) ? 1 : 0]),
    r: board.tracks.map((t) => [t.key, t.label, t.time, t.who ?? "", t.on.join(","), t.done.join(",")]),
  });
}

// ───────────────────────── the message ─────────────────────────

const discordT = (at: number, style: "t" | "R") => `<t:${Math.floor(at / 1000)}:${style}>`;

function itemLine(i: DayItem, past: boolean): string {
  const time = i.at !== null ? `${discordT(i.at, "t")} ` : "";
  const who = i.who ? ` · ${i.who}` : "";
  const body = `${time}${KIND_EMOJI[i.kind]} ${i.text}${who}`;
  if (i.done) return `✅ ~~${body}~~`;
  return past ? `-# ${body}` : `• ${body}`;
}

/**
 * The text under the picture: each day's list (times shown in each reader's own time zone), empty days folded
 * into one line, and the daily strip. Fits one Discord message.
 */
export function boardText(board: Board, now: number, opts: { title?: string; footer?: string } = {}, limit = 1900): string {
  const head = [`📅 **${opts.title ?? "This week"}** · ${weekRange(board.start)}`];
  const next = nextUp(board, now);
  if (next?.at) head.push(`⏭️ Next up: **${next.text}** ${discordT(next.at, "R")}`);
  const byDay = new Map(board.days.map((d) => [d, [] as DayItem[]]));
  for (const i of sortItems(board.items)) byDay.get(i.day)?.push(i);

  const sections: { day: string; lines: string[] }[] = [];
  const empty: string[] = [];
  for (const d of board.days) {
    const list = byDay.get(d)!;
    if (!list.length) {
      if (d >= board.today) empty.push(dayShort(d));
      continue;
    }
    const label = d === board.today ? `__**${dayShort(d)} · today**__` : d < board.today ? `-# ${dayShort(d)}` : `**${dayShort(d)}**`;
    sections.push({ day: d, lines: [label, ...list.map((i) => itemLine(i, isPast(i, board.today, now)))] });
  }

  const strip = board.tracks.length
    ? `**Every day** · ${board.tracks.map((t) => `${t.emoji} ${t.label}${t.time ? ` ${clockLabel(t.time)}` : ""} ${t.done.filter((d) => t.on.includes(d)).length}/${t.on.length}${t.who ? ` (${t.who})` : ""}`).join(" · ")}`
    : "";
  const tail = [empty.length ? `-# Nothing yet: ${empty.join(", ")}` : "", strip, opts.footer ?? ""].filter(Boolean);

  // Past days fold first, then the busiest day loses its last lines, until it fits.
  const secs = sections.map((s) => ({ ...s, lines: [...s.lines], more: 0 }));
  const render = () =>
    [...head, "", ...secs.flatMap((s) => [...s.lines, ...(s.more ? [`-# +${s.more} more`] : []), ""]), ...tail].join("\n").replace(/\n{3,}/g, "\n\n").trim();
  let text = render();
  for (const s of secs) {
    if (text.length <= limit) break;
    if (s.day < board.today && s.lines.length > 1) {
      const n = s.lines.length - 1;
      s.lines = [s.lines[0]!, `-# ${n} thing${n === 1 ? "" : "s"}`];
      text = render();
    }
  }
  while (text.length > limit) {
    const longest = secs.filter((s) => s.lines.length > 2).sort((a, b) => b.lines.length - a.lines.length)[0];
    if (!longest) break;
    longest.lines.pop();
    longest.more++;
    text = render();
  }
  return text.slice(0, limit);
}

// ───────────────────────── the picture ─────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Emoji don't draw in the picture's fonts, so they're taken out (the colour bar says what kind it is). */
export function plain(s: string): string {
  return s
    .replace(/<a?:\w+:\d+>/g, "")
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Wrap text to lines of about `max` characters (Inter at this size), at most `lines` lines with an ellipsis. */
export function wrap(text: string, max: number, lines = 2): string[] {
  const words = text.split(" ").filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const w0 of words) {
    let w = w0;
    while (w.length > max) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      out.push(w.slice(0, max - 1) + "-");
      w = w.slice(max - 1);
    }
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= max) cur += ` ${w}`;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  if (out.length <= lines) return out;
  const kept = out.slice(0, lines);
  const last = kept[lines - 1]!;
  kept[lines - 1] = last.length < max ? `${last}…` : `${last.slice(0, max - 1).replace(/\s+\S*$/, "") || last.slice(0, max - 1)}…`;
  return kept;
}

export interface PictureOpts {
  title?: string;
  /** "Updated 5:42 PM" */
  updated?: string;
  timeZone: string;
  now: number;
  /** Show "type one in this channel" beside the plans (the live channel only). */
  hint?: boolean;
}

/** The board as an SVG: seven day columns, today in orange, past things faded, the daily strip under it. */
export function boardSvg(board: Board, o: PictureOpts): string {
  const W = 1400;
  const M = 28;
  const GUT = 176; // left column: section names and the strip's labels
  const GAP = 8;
  const colW = (W - M * 2 - GUT - GAP * 6) / 7;
  const colX = (k: number) => M + GUT + k * (colW + GAP);
  const CH = 15; // characters per line in a column at 15px
  const byDay = new Map(board.days.map((d) => [d, [] as DayItem[]]));
  for (const i of sortItems(board.items)) byDay.get(i.day)?.push(i);

  // Lay out each day's items first, so the grid is as tall as the busiest day (with a cap).
  const MAX_H = 560;
  const laid = board.days.map((d) => {
    const boxes: { item: DayItem; lines: string[]; time: string; h: number }[] = [];
    let used = 0;
    let hidden = 0;
    for (const item of byDay.get(d)!) {
      const time = item.at !== null ? clockLabel(hhmmOf(item.at, o.timeZone)) : item.kind === "birthday" ? "All day" : "";
      const label = plain(item.text) || KIND_LABEL[item.kind];
      const lines = wrap(item.who ? `${label} · ${item.who}` : label, CH, 3);
      const h = 12 + (time ? 17 : 0) + lines.length * 19 + 6;
      if (used + h > MAX_H - 30) {
        hidden++;
        continue;
      }
      boxes.push({ item, lines, time, h });
      used += h + 6;
    }
    return { d, boxes, hidden, used };
  });
  const gridTop = 150;
  const gridH = Math.max(200, Math.min(MAX_H, Math.max(...laid.map((l) => l.used + (l.hidden ? 28 : 0))) + 16));
  const stripTop = gridTop + gridH + 34;
  const rowH = 38;
  const stripH = board.tracks.length ? 30 + board.tracks.length * rowH : 0;
  const legendY = stripTop + stripH + (board.tracks.length ? 26 : 0);
  const H = legendY + 40;

  const parts: string[] = [];
  parts.push(`<rect width="${W}" height="${H}" fill="#fbf7f2"/>`);
  // Header
  parts.push(`<text x="${M}" y="64" font-family="Fredoka" font-weight="700" font-size="44" fill="${NAVY}">${esc(o.title ?? "This week")}</text>`);
  parts.push(`<text x="${M}" y="100" font-size="20" fill="#5b6275">${esc(weekRange(board.start))}${o.updated ? `  ·  ${esc(o.updated)}` : ""}</text>`);
  const total = board.items.length;
  const left = board.items.filter((i) => !i.done && !isPast(i, board.today, o.now)).length;
  parts.push(`<text x="${W - M}" y="64" text-anchor="end" font-family="Fredoka" font-weight="700" font-size="30" fill="${ORANGE}">${left} ahead</text>`);
  parts.push(`<text x="${W - M}" y="98" text-anchor="end" font-size="18" fill="#5b6275">${total} thing${total === 1 ? "" : "s"} this week</text>`);

  // Day headers + columns
  for (const [k, l] of laid.entries()) {
    const x = colX(k);
    const isToday = l.d === board.today;
    const past = l.d < board.today;
    parts.push(`<rect x="${x}" y="${gridTop - 40}" width="${colW}" height="${gridH + 40}" rx="14" fill="${isToday ? "#fff4dc" : "#ffffff"}" stroke="${isToday ? ORANGE : "#e6e1da"}" stroke-width="${isToday ? 3 : 1.5}"/>`);
    parts.push(`<rect x="${x}" y="${gridTop - 40}" width="${colW}" height="36" rx="14" fill="${isToday ? ORANGE : past ? "#eeeae4" : NAVY}"/>`);
    parts.push(`<rect x="${x}" y="${gridTop - 18}" width="${colW}" height="14" fill="${isToday ? ORANGE : past ? "#eeeae4" : NAVY}"/>`);
    parts.push(`<text x="${x + colW / 2}" y="${gridTop - 15}" text-anchor="middle" font-weight="700" font-size="17" fill="${past ? "#8a8f9c" : "#ffffff"}">${esc(dayShort(l.d).toUpperCase())}${isToday ? " · TODAY" : ""}</text>`);
    let y = gridTop + 8;
    for (const b of l.boxes) {
      const faded = b.item.done || isPast(b.item, board.today, o.now);
      const color = KIND_COLOR[b.item.kind];
      parts.push(`<g opacity="${faded ? 0.45 : 1}">`);
      parts.push(`<rect x="${x + 7}" y="${y}" width="${colW - 14}" height="${b.h}" rx="8" fill="#ffffff"/>`);
      parts.push(`<rect x="${x + 7}" y="${y}" width="${colW - 14}" height="${b.h}" rx="8" fill="${color}" fill-opacity="0.10"/>`);
      parts.push(`<rect x="${x + 7}" y="${y}" width="5" height="${b.h}" rx="2.5" fill="${color}"/>`);
      let ty = y + 20;
      if (b.time) {
        parts.push(`<text x="${x + 19}" y="${ty}" font-weight="700" font-size="14" fill="${color}">${esc(b.time)}</text>`);
        ty += 17;
      }
      for (const line of b.lines) {
        parts.push(`<text x="${x + 19}" y="${ty}" font-size="15" fill="${NAVY}"${b.item.done ? ` text-decoration="line-through"` : ""}>${esc(line)}</text>`);
        ty += 19;
      }
      if (b.item.done) parts.push(`<circle cx="${x + colW - 22}" cy="${y + 15}" r="8" fill="${KIND_COLOR.habit}"/><path d="M${x + colW - 26},${y + 15} l3,3 l6,-6" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round"/>`);
      parts.push(`</g>`);
      y += b.h + 6;
    }
    if (l.hidden) parts.push(`<text x="${x + colW / 2}" y="${y + 18}" text-anchor="middle" font-size="14" font-weight="700" fill="#5b6275">+${l.hidden} more</text>`);
    if (!l.boxes.length && !l.hidden) parts.push(`<text x="${x + colW / 2}" y="${gridTop + 40}" text-anchor="middle" font-size="15" fill="#b3b0aa">${past ? "" : "Free"}</text>`);
  }
  parts.push(`<text x="${M}" y="${gridTop + 4}" font-family="Fredoka" font-weight="700" font-size="22" fill="${NAVY}">Plans</text>`);
  if (o.hint) {
    parts.push(`<text x="${M}" y="${gridTop + 30}" font-size="14" fill="#5b6275">Type one in this</text>`);
    parts.push(`<text x="${M}" y="${gridTop + 48}" font-size="14" fill="#5b6275">channel, like</text>`);
    parts.push(`<text x="${M}" y="${gridTop + 66}" font-size="14" font-style="italic" fill="#5b6275">"gym thu 6pm"</text>`);
  }

  // The daily strip: one row per daily thing, a dot per day.
  if (board.tracks.length) {
    parts.push(`<text x="${M}" y="${stripTop + 4}" font-family="Fredoka" font-weight="700" font-size="22" fill="${NAVY}">Every day</text>`);
    for (const [r, t] of board.tracks.entries()) {
      const y = stripTop + 24 + r * rowH;
      if (r % 2 === 0) parts.push(`<rect x="${M - 8}" y="${y}" width="${W - M * 2 + 16}" height="${rowH}" rx="10" fill="#f1ece5"/>`);
      const count = t.done.filter((d) => t.on.includes(d)).length;
      const label = wrap(`${plain(t.label)}${t.who ? ` · ${t.who}` : ""}`, 17, 1)[0] ?? "";
      parts.push(`<text x="${M}" y="${y + 17}" font-size="15" font-weight="700" fill="${NAVY}">${esc(label)}</text>`);
      parts.push(`<text x="${M}" y="${y + 33}" font-size="12.5" fill="#5b6275">${esc([t.time ? clockLabel(t.time) : "", `${count}/${t.on.length} this week`].filter(Boolean).join(" · "))}</text>`);
      for (const [k, d] of board.days.entries()) {
        const cx = colX(k) + colW / 2;
        const cy = y + rowH / 2;
        const color = t.kind === "reminder" ? KIND_COLOR.reminder : t.kind === "habit" ? KIND_COLOR.habit : KIND_COLOR.event;
        if (!t.on.includes(d)) {
          parts.push(`<line x1="${cx - 6}" y1="${cy}" x2="${cx + 6}" y2="${cy}" stroke="#cfcac2" stroke-width="2"/>`);
        } else if (t.done.includes(d)) {
          parts.push(`<circle cx="${cx}" cy="${cy}" r="11" fill="${color}"/><path d="M${cx - 5},${cy} l3.5,3.5 l6.5,-7" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
        } else if (d === board.today) {
          parts.push(`<circle cx="${cx}" cy="${cy}" r="10" fill="#ffffff" stroke="${ORANGE}" stroke-width="3"/>`);
        } else if (d < board.today) {
          parts.push(`<circle cx="${cx}" cy="${cy}" r="9" fill="none" stroke="#c4bfb7" stroke-width="2"/>`);
        } else {
          parts.push(`<circle cx="${cx}" cy="${cy}" r="9" fill="none" stroke="#e0dbd3" stroke-width="2" stroke-dasharray="3 3"/>`);
        }
      }
    }
  }

  // Legend: only the kinds on the board.
  const kinds = (Object.keys(KIND_LABEL) as ItemKind[]).filter((k) => board.items.some((i) => i.kind === k));
  let lx = M;
  for (const k of kinds) {
    parts.push(`<rect x="${lx}" y="${legendY - 13}" width="14" height="14" rx="4" fill="${KIND_COLOR[k]}"/>`);
    parts.push(`<text x="${lx + 20}" y="${legendY}" font-size="15" fill="#5b6275">${KIND_LABEL[k]}</text>`);
    lx += 34 + KIND_LABEL[k].length * 8.5;
  }
  parts.push(`<text x="${W - M}" y="${legendY}" text-anchor="end" font-size="14" fill="#9a9488">Dodo keeps this up to date by itself</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter">${parts.join("")}</svg>`;
}

export function boardPng(board: Board, o: PictureOpts): Buffer {
  return new Resvg(boardSvg(board, o), { font: resvgFonts() }).render().asPng();
}

// ───────────────────────── gathering ─────────────────────────

export interface WeekPerson {
  id: string;
  name: string;
  /** May this person's private things (DM-only check-ins, calendar, forms, DM reminders) show here? */
  privateOk: boolean;
}

export interface WeekPlan {
  id: number;
  user_id: string;
  day: string;
  minutes: number | null;
  text: string;
  done: number;
}

export interface WeekReminder {
  id: number;
  user_id: string;
  text: string;
  due_at: number;
  repeat: Repeat | null;
  status: string;
  /** Set in a channel everyone looking at the board can see. */
  public: boolean;
}

export interface WeekInput {
  start: string;
  today: string;
  now: number;
  timeZone: string;
  people: WeekPerson[];
  /** Midnight at the start of each day, and of the day after Sunday (8 values). */
  bounds: number[];
  plans: WeekPlan[];
  reminders: WeekReminder[];
  /** Calendar events and plans people wrote in #today and friends, already read by collectCommitments. */
  commitments: { user_id: string; key: string; day: string; at: number | null; text: string; source: string; public: boolean }[];
  birthdays: { name: string; month: number; day: number }[];
  checkins: { user_id: string; id: string; name: string; emoji: string; at: string; private: boolean; doneDays: string[] }[];
  habits: { user_id: string; id: string; name: string; emoji: string; cadence: string; slot?: string; dueDays: string[]; doneDays: string[] }[];
  forms: { user_id: string; id: string; name: string; emoji: string; every: "weekly" | "monthly"; day: number; hour: number }[];
  dodo: { review?: { weekday: number; hour: number }; tidy?: { weekday: number; hour: number }; recapFor?: string[] };
  /** Most rows in the "Every day" strip. */
  maxTracks?: number;
}

const firstName = (n: string) => n.split(/\s+/)[0] ?? n;

/** Turn everything gathered into one board, keeping private things to the people allowed to see them. */
export function collectWeek(w: WeekInput): Board {
  const days = weekDays(w.start);
  const inWeek = (d: string) => d >= days[0]! && d <= days[6]!;
  const person = new Map(w.people.map((p) => [p.id, p]));
  const allowed = (uid: string, isPrivate: boolean) => {
    const p = person.get(uid);
    return Boolean(p) && (!isPrivate || p!.privateOk);
  };
  const at = (day: string, hour: number, minute = 0) => {
    const k = days.indexOf(day);
    return k < 0 ? null : w.bounds[k]! + (hour * 60 + minute) * 60_000;
  };
  const items: (DayItem & { owner?: string })[] = [];
  const tracks: (Track & { owner?: string })[] = [];

  for (const p of w.plans) {
    if (!inWeek(p.day) || !person.has(p.user_id)) continue;
    items.push({ key: `plan:${p.id}`, day: p.day, at: p.minutes === null ? null : at(p.day, 0, p.minutes), text: p.text, kind: "plan", done: p.done === 1, owner: p.user_id });
  }

  for (const r of w.reminders) {
    if (!allowed(r.user_id, !r.public) || r.status === "cancelled") continue;
    if (r.repeat === "daily" || r.repeat === "weekdays") {
      if (r.status !== "pending") continue;
      const on = r.repeat === "daily" ? days : days.slice(0, 5);
      const time = hhmmOf(r.due_at, w.timeZone);
      const [h, m] = time.split(":").map(Number) as [number, number];
      const done = on.filter((d) => (at(d, h, m) ?? Infinity) < w.now);
      tracks.push({ key: `rem:${r.id}`, label: r.text, emoji: "⏰", time, kind: "reminder", on, done, owner: r.user_id });
      continue;
    }
    for (const t of reminderTimes(r.due_at, r.repeat, w.bounds[0]!, w.bounds[7]!)) {
      const sent = t < r.due_at || r.status === "done" || t < w.now;
      items.push({ key: `rem:${r.id}:${t}`, day: dayOf(t, w.timeZone), at: t, text: r.text, kind: "reminder", done: sent && t < w.now, owner: r.user_id });
    }
  }

  for (const c of w.commitments) {
    if (!inWeek(c.day) || !allowed(c.user_id, !c.public)) continue;
    items.push({ key: `${c.key}:${c.user_id}`, day: c.day, at: c.at, text: c.text, kind: c.source === "calendar" ? "event" : "plan", owner: c.user_id });
  }

  for (const d of days) {
    const [, mo, dd] = d.split("-").map(Number);
    for (const b of w.birthdays) if (b.month === mo && b.day === dd) items.push({ key: `bday:${b.name}:${d}`, day: d, at: null, text: `${b.name}'s birthday`, kind: "birthday" });
  }

  for (const c of w.checkins) {
    if (!allowed(c.user_id, c.private)) continue;
    tracks.push({ key: `ck:${c.user_id}:${c.id}`, label: c.name, emoji: c.emoji, time: c.at, kind: "checkin", on: days, done: c.doneDays.filter(inWeek), owner: c.user_id });
  }

  for (const h of w.habits) {
    if (!allowed(h.user_id, false)) continue;
    if (h.cadence === "daily") {
      tracks.push({ key: `life:${h.user_id}:${h.id}`, label: h.name, emoji: h.emoji, time: null, kind: "habit", on: days, done: h.doneDays.filter(inWeek), owner: h.user_id });
      continue;
    }
    for (const d of h.dueDays.filter(inWeek)) {
      const done = h.doneDays.some((x) => x >= d && inWeek(x));
      items.push({ key: `life:${h.user_id}:${h.id}:${d}`, day: d, at: null, text: h.name, kind: "habit", done, owner: h.user_id });
    }
  }

  for (const f of w.forms) {
    if (!allowed(f.user_id, true)) continue;
    for (const d of days) {
      const hit = f.every === "weekly" ? weekdayOf(d) === f.day : Number(d.slice(8)) === f.day;
      if (hit) items.push({ key: `form:${f.user_id}:${f.id}:${d}`, day: d, at: at(d, f.hour), text: f.name, kind: "form", owner: f.user_id });
    }
  }

  const dodoDay = (weekday: number) => days.find((d) => weekdayOf(d) === weekday)!;
  if (w.dodo.review) {
    const d = dodoDay(w.dodo.review.weekday);
    items.push({ key: `dodo:review:${d}`, day: d, at: at(d, w.dodo.review.hour), text: w.dodo.recapFor?.length ? "Weekly review + your recap" : "Weekly review", kind: "dodo" });
  }
  if (w.dodo.tidy) {
    const d = dodoDay(w.dodo.tidy.weekday);
    items.push({ key: `dodo:tidy:${d}`, day: d, at: at(d, w.dodo.tidy.hour), text: "Server tidy-up", kind: "dodo" });
  }

  // The same thing from two places (a calendar event and the #today post about it) shows once.
  const rank: Record<ItemKind, number> = { event: 0, plan: 1, reminder: 2, form: 3, habit: 4, birthday: 5, dodo: 6 };
  const kept: typeof items = [];
  for (const x of [...items].sort((a, b) => rank[a.kind] - rank[b.kind])) {
    // Only across sources: two plans the same day ("gym with Sam", "gym with Alex") are two plans.
    const dup = kept.find((k) => k.day === x.day && k.owner === x.owner && k.kind !== x.kind && k.kind !== "dodo" && x.kind !== "dodo" && sameText(k.text, x.text));
    if (dup) {
      if (dup.at === null && x.at !== null) dup.at = x.at;
      dup.done = dup.done || x.done;
      continue;
    }
    kept.push({ ...x });
  }

  // Names only when the board is shared by more than one person with things on it.
  const owners = new Set([...kept, ...tracks].map((x) => x.owner).filter(Boolean));
  const named = owners.size > 1;
  const strip = <T extends { owner?: string }>(x: T): Omit<T, "owner"> & { who?: string } => {
    const { owner, ...rest } = x;
    return named && owner ? { ...rest, who: firstName(person.get(owner)?.name ?? "") } : rest;
  };
  const order: Record<Track["kind"], number> = { checkin: 0, habit: 1, reminder: 2 };
  return {
    start: w.start,
    today: w.today,
    days,
    items: sortItems(kept.map((x) => strip(x))),
    tracks: tracks
      .sort((a, b) => order[a.kind] - order[b.kind] || (a.time ?? "99").localeCompare(b.time ?? "99"))
      .slice(0, w.maxTracks ?? 10)
      .map((t) => strip(t)),
  };
}

function sameText(a: string, b: string): boolean {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  if (x === y) return true;
  if (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x))) return true;
  const A = new Set(x.split(/\W+/).filter((s) => s.length > 2));
  const B = new Set(y.split(/\W+/).filter((s) => s.length > 2));
  if (!A.size || !B.size) return false;
  let n = 0;
  for (const s of A) if (B.has(s)) n++;
  return n / Math.min(A.size, B.size) >= 0.75;
}
