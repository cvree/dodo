// Patch notes as an MS Paint drawing. After each update goes live, Dodo posts one picture in #patch-notes: a
// scribbly Paint window with Dodo in the middle and arrows out to what changed (NEW!, FIXED, BETTER), plus the
// same list in words under it. Everything here is pure (text in, SVG/PNG out) so it can be tested and previewed
// with scripts/sample-patchnotes.ts. The Discord side is patchchannel.ts.
import { Resvg } from "@resvg/resvg-js";
import { resvgFonts } from "./fonts.js";

export type ChangeKind = "new" | "fixed" | "better";

export interface PatchChange {
  kind: ChangeKind;
  /** The short name of the change, like "Ask Dodo anything". */
  headline: string;
  /** The rest of the commit title, when it had a "headline: detail" shape. */
  detail: string;
}

export interface PatchNotes {
  /** Short commit id of the version that just went live. */
  sha: string;
  /** When it went live (ms). */
  at: number;
  changes: PatchChange[];
}

/** Commits that say nothing to a person: "Merge branch 'main' into …", version bumps, typo-only fixes. */
const NOISE = /^(merge (branch|remote-tracking|pull request)\b|bump\b|wip\b|chore\b|typo\b)/i;
const FIXED = /\b(fix|fixes|fixed|fixing|bug|crash(es|ing)?|broken|stops? \w+ing|no longer|rolled? back)\b/i;
const BETTER = /^(improve|make|speed|tidy|clean|polish|cut|rework|redesign|simplify|shorten|update|tune)\b|\b(better|faster|fewer|easier|smaller|clearer|quicker|now (shows|works|uses|reads|keeps))\b/i;

export function kindOf(title: string): ChangeKind {
  if (FIXED.test(title)) return "fixed";
  if (BETTER.test(title)) return "better";
  return "new";
}

/** "Ask Dodo anything: it works out…" → headline + detail. Long titles with no colon stay whole as the headline. */
export function splitTitle(title: string): { headline: string; detail: string } {
  const t = title
    .replace(/\s*\(#\d+\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^merge\s+(.+?)\s+into\s+main\b\s*/i, "$1")
    .replace(/^merge\s+/i, "")
    .trim();
  const m = /^(.{3,70}?)\s*[:;—–]\s+(.+)$/.exec(t);
  if (m) return { headline: m[1]!.trim(), detail: m[2]!.trim() };
  return { headline: t, detail: "" };
}

/** Commit titles (newest first, as git log gives them) → patch notes, oldest change first. */
export function buildNotes(sha: string, titles: string[], at = Date.now()): PatchNotes {
  const seen = new Set<string>();
  const changes: PatchChange[] = [];
  for (const raw of [...titles].reverse()) {
    const title = raw.trim();
    if (!title || NOISE.test(title)) continue;
    const { headline, detail } = splitTitle(title);
    const key = headline.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    changes.push({ kind: kindOf(title), headline, detail });
  }
  return { sha, at, changes };
}

const LABEL: Record<ChangeKind, { stamp: string; emoji: string; word: string }> = {
  new: { stamp: "NEW!", emoji: "🆕", word: "New" },
  fixed: { stamp: "FIXED", emoji: "🩹", word: "Fixed" },
  better: { stamp: "BETTER", emoji: "✨", word: "Better" },
};

/** The words posted under the picture. Fits one Discord message. */
export function notesText(n: PatchNotes, timeZone = "America/Los_Angeles"): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", month: "long", day: "numeric" }).format(new Date(n.at));
  const head = `🎨 **Patch notes, ${day}** · version \`${n.sha}\``;
  if (!n.changes.length) return `${head}\nSmall behind-the-scenes fixes. Nothing you'll notice.`;
  const lines = n.changes.map((c) => `${LABEL[c.kind].emoji} **${c.headline}**${c.detail ? `: ${c.detail}` : ""}`);
  const foot = "\n\n`/status` shows the version I'm running.";
  let out = head;
  for (let i = 0; i < lines.length; i++) {
    const next = `${out}\n${lines[i]!.length > 400 ? `${lines[i]!.slice(0, 397)}…` : lines[i]}`;
    if (next.length + foot.length + 30 > 2000) {
      out += `\n…and ${lines.length - i} more.`;
      break;
    }
    out = next;
  }
  return out + foot;
}

// ───────────────────────── the drawing ─────────────────────────

/** A tiny seeded random so the same version always gets the same wobble. */
function rng(seed: string): () => number {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (v: number) => v.toFixed(1);

/** Wrap words into lines of at most `max` characters, at most `rows` lines (the last one gets "…" if cut). */
export function wrap(text: string, max: number, rows: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const word = w.length > max ? `${w.slice(0, max - 1)}…` : w;
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= max) cur += ` ${word}`;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= rows) return lines;
  const kept = lines.slice(0, rows);
  const last = kept[rows - 1]!;
  kept[rows - 1] = `${last.length > max - 1 ? last.slice(0, max - 1) : last}…`;
  return kept;
}

/** A hand-drawn line: a few points along it, each nudged a little, joined smoothly. */
function wobblyLine(r: () => number, x1: number, y1: number, x2: number, y2: number, amp = 3): string {
  const steps = Math.max(2, Math.round(Math.hypot(x2 - x1, y2 - y1) / 40));
  let d = `M${f(x1 + (r() - 0.5) * amp)},${f(y1 + (r() - 0.5) * amp)}`;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    d += ` L${f(x1 + (x2 - x1) * t + (r() - 0.5) * amp * 2)},${f(y1 + (y2 - y1) * t + (r() - 0.5) * amp * 2)}`;
  }
  return d;
}

/** A box drawn with the mouse: four wobbly sides that don't quite meet. */
function wobblyBox(r: () => number, x: number, y: number, w: number, h: number): string {
  const o = () => (r() - 0.5) * 8;
  return [
    wobblyLine(r, x + o(), y + o(), x + w + o(), y + o()),
    wobblyLine(r, x + w + o(), y + o(), x + w + o(), y + h + o()),
    wobblyLine(r, x + w + o(), y + h + o(), x + o(), y + h + o()),
    wobblyLine(r, x + o(), y + h + o(), x + o(), y + o()),
  ].join(" ");
}

/** A lumpy circle, like the Paint ellipse tool dragged by hand. */
function wobblyEllipse(r: () => number, cx: number, cy: number, rx: number, ry: number, amp = 4): string {
  const n = 22;
  const pts: string[] = [];
  const start = r() * Math.PI * 2;
  for (let i = 0; i <= n + 1; i++) {
    const a = start + (i / n) * Math.PI * 2;
    const k = 1 + (r() - 0.5) * (amp / Math.max(rx, ry));
    pts.push(`${f(cx + Math.cos(a) * rx * k)},${f(cy + Math.sin(a) * ry * k)}`);
  }
  return `M${pts.join(" L")}`;
}

const STAMP_COLOR: Record<ChangeKind, string> = { new: "#ff0000", fixed: "#008000", better: "#0000ff" };
const BOX_FILL: Record<ChangeKind, string> = { new: "#ffff80", fixed: "#80ff80", better: "#80ffff" };
const PALETTE = [
  "#000000", "#808080", "#800000", "#808000", "#008000", "#008080", "#000080", "#800080", "#808040", "#004040", "#0080ff", "#004080", "#8000ff", "#804000",
  "#ffffff", "#c0c0c0", "#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ffff80", "#00ff80", "#80ffff", "#8080ff", "#ff0080", "#ff8040",
];

/** The bevelled grey edges every Windows 98 control had. */
function bevel(x: number, y: number, w: number, h: number, inset = false): string {
  const [lt, rb] = inset ? ["#808080", "#ffffff"] : ["#ffffff", "#808080"];
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#c0c0c0"/><path d="M${x},${y + h} L${x},${y} L${x + w},${y}" stroke="${lt}" stroke-width="2" fill="none"/><path d="M${x + w},${y} L${x + w},${y + h} L${x},${y + h}" stroke="${rb}" stroke-width="2" fill="none"/>`;
}

/** Dodo, drawn the way anyone draws a bird in Paint. */
function dodoDoodle(r: () => number, cx: number, cy: number): string {
  const s = (d: string, color: string, w = 5, fill = "none") => `<path d="${d}" stroke="${color}" stroke-width="${w}" fill="${fill}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return [
    // body and head, bucket-filled
    s(wobblyEllipse(r, cx, cy + 20, 105, 82), "#000000", 5, "#8080c0"),
    s(wobblyEllipse(r, cx + 70, cy - 70, 48, 44), "#000000", 5, "#8080c0"),
    // big hooked beak
    s(`M${cx + 108},${cy - 82} Q${cx + 168},${cy - 78} ${cx + 160},${cy - 44} Q${cx + 140},${cy - 52} ${cx + 110},${cy - 56} Z`, "#000000", 5, "#ffff00"),
    // eye
    `<circle cx="${cx + 82}" cy="${cy - 80}" r="10" fill="#ffffff" stroke="#000" stroke-width="3"/><circle cx="${cx + 85}" cy="${cy - 79}" r="5" fill="#000"/>`,
    // wing scribble and tail tuft
    s(`M${cx - 40},${cy} Q${cx + 10},${cy - 20} ${cx + 30},${cy + 30} Q${cx - 10},${cy + 50} ${cx - 40},${cy}`, "#000080", 4, "#c0c0ff"),
    s(`M${cx - 100},${cy - 5} L${cx - 135},${cy - 35} M${cx - 102},${cy + 8} L${cx - 145},${cy - 8} M${cx - 100},${cy + 22} L${cx - 138},${cy + 20}`, "#000000", 5),
    // stick legs
    s(`M${cx - 30},${cy + 98} L${cx - 38},${cy + 140} L${cx - 60},${cy + 146} M${cx - 38},${cy + 140} L${cx - 20},${cy + 148}`, "#ff8040", 6),
    s(`M${cx + 30},${cy + 98} L${cx + 34},${cy + 140} L${cx + 12},${cy + 148} M${cx + 34},${cy + 140} L${cx + 54},${cy + 146}`, "#ff8040", 6),
    // name on its tummy
    `<text x="${cx - 8}" y="${cy + 52}" font-family="Comic Neue" font-weight="700" font-size="30" fill="#000" text-anchor="middle" transform="rotate(-6 ${cx} ${cy + 52})">DODO</text>`,
  ].join("");
}

/** An arrow from Dodo out to a change, with the two-stroke head everyone draws. */
function arrow(r: () => number, x1: number, y1: number, x2: number, y2: number, color: string): string {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const head = 22;
  const h1 = `M${f(x2)},${f(y2)} L${f(x2 - head * Math.cos(a - 0.45))},${f(y2 - head * Math.sin(a - 0.45))}`;
  const h2 = `M${f(x2)},${f(y2)} L${f(x2 - head * Math.cos(a + 0.45))},${f(y2 - head * Math.sin(a + 0.45))}`;
  return `<path d="${wobblyLine(r, x1, y1, x2, y2, 5)} ${h1} ${h2}" stroke="${color}" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
}

export const MAX_BOXES = 6;

/** The whole picture: a Windows-98-style Paint window with the doodle on its canvas. */
export function patchSvg(n: PatchNotes, timeZone = "America/Los_Angeles"): string {
  const r = rng(n.sha || "dodo");
  const W = 1280;
  const H = 900;
  // window chrome
  const cx0 = 64; // canvas left (after the tool box)
  const cy0 = 62; // canvas top (after title + menu)
  const cw = W - cx0 - 10;
  const ch = H - cy0 - 112; // room for the palette and status bar
  const chrome: string[] = [];
  chrome.push(bevel(0, 0, W, H));
  chrome.push(`<defs><linearGradient id="tb" x1="0" x2="1"><stop offset="0" stop-color="#000080"/><stop offset="1" stop-color="#1084d0"/></linearGradient></defs>`);
  chrome.push(`<rect x="4" y="4" width="${W - 8}" height="28" fill="url(#tb)"/>`);
  chrome.push(`<ellipse cx="18" cy="18" rx="8" ry="7" fill="#ffff80" stroke="#000" stroke-width="1"/><circle cx="15" cy="15" r="2" fill="#ff0000"/><circle cx="20" cy="14" r="2" fill="#0000ff"/><circle cx="22" cy="19" r="2" fill="#00a000"/>`);
  chrome.push(`<text x="34" y="24" font-family="Inter" font-weight="700" font-size="15" fill="#ffffff">patch_notes_${esc(n.sha)}.bmp - Paint</text>`);
  for (const [i, glyph] of ["_", "□", "×"].entries()) {
    const bx = W - 26 - (2 - i) * 22 - (i === 2 ? 0 : 2);
    chrome.push(bevel(bx, 8, 20, 18));
    chrome.push(`<text x="${bx + 10}" y="${glyph === "_" ? 20 : 22}" font-family="Inter" font-weight="700" font-size="14" text-anchor="middle" fill="#000">${glyph}</text>`);
  }
  chrome.push(
    ["File", "Edit", "View", "Image", "Colors", "Help"]
      .map((m, i) => `<text x="${12 + i * 62}" y="52" font-family="Inter" font-size="15" fill="#000"><tspan text-decoration="underline">${m[0]}</tspan>${m.slice(1)}</text>`)
      .join(""),
  );
  // tool box: two columns of little buttons, one pressed in (the pencil, of course)
  for (let i = 0; i < 16; i++) {
    const bx = 8 + (i % 2) * 26;
    const by = cy0 + 4 + Math.floor(i / 2) * 26;
    chrome.push(bevel(bx, by, 24, 24, i === 6));
    const icons = [
      `<path d="M${bx + 5},${by + 6} L${bx + 19},${by + 6} L${bx + 19},${by + 18} L${bx + 5},${by + 18} Z" stroke="#000" stroke-dasharray="2 2" fill="none"/>`,
      `<rect x="${bx + 6}" y="${by + 6}" width="12" height="12" stroke="#000" stroke-dasharray="2 2" fill="none"/>`,
      `<rect x="${bx + 6}" y="${by + 9}" width="12" height="8" fill="#ff80c0" stroke="#000"/>`,
      `<path d="M${bx + 6},${by + 8} L${bx + 14},${by + 16} L${bx + 18},${by + 12} Z" fill="#00ff00" stroke="#000"/>`,
      `<circle cx="${bx + 10}" cy="${by + 10}" r="4" fill="none" stroke="#000" stroke-width="2"/><path d="M${bx + 13},${by + 13} L${bx + 19},${by + 19}" stroke="#000" stroke-width="2"/>`,
      `<path d="M${bx + 7},${by + 17} L${bx + 12},${by + 7} L${bx + 17},${by + 17}" fill="#ffff00" stroke="#000"/>`,
      `<path d="M${bx + 6},${by + 18} L${bx + 17},${by + 7} L${bx + 19},${by + 9} L${bx + 8},${by + 20} Z" fill="#ffff00" stroke="#000"/>`,
      `<path d="M${bx + 7},${by + 17} Q${bx + 12},${by + 4} ${bx + 18},${by + 8}" stroke="#000" stroke-width="3" fill="none"/>`,
      `<circle cx="${bx + 12}" cy="${by + 12}" r="1" fill="#000"/><circle cx="${bx + 9}" cy="${by + 9}" r="1" fill="#000"/><circle cx="${bx + 15}" cy="${by + 10}" r="1" fill="#000"/><circle cx="${bx + 11}" cy="${by + 15}" r="1" fill="#000"/>`,
      `<text x="${bx + 12}" y="${by + 18}" font-family="Inter" font-weight="700" font-size="15" text-anchor="middle" fill="#000">A</text>`,
      `<path d="M${bx + 5},${by + 19} L${bx + 19},${by + 5}" stroke="#000" stroke-width="2"/>`,
      `<path d="M${bx + 5},${by + 18} Q${bx + 10},${by + 2} ${bx + 19},${by + 18}" stroke="#000" stroke-width="2" fill="none"/>`,
      `<rect x="${bx + 5}" y="${by + 7}" width="14" height="10" stroke="#000" stroke-width="2" fill="none"/>`,
      `<path d="M${bx + 5},${by + 17} L${bx + 9},${by + 6} L${bx + 19},${by + 9} L${bx + 15},${by + 18} Z" stroke="#000" stroke-width="2" fill="none"/>`,
      `<ellipse cx="${bx + 12}" cy="${by + 12}" rx="7" ry="5" stroke="#000" stroke-width="2" fill="none"/>`,
      `<rect x="${bx + 5}" y="${by + 7}" width="14" height="10" rx="4" stroke="#000" stroke-width="2" fill="none"/>`,
    ];
    chrome.push(icons[i]!);
  }
  // canvas well
  chrome.push(`<rect x="${cx0 - 4}" y="${cy0}" width="${cw + 8}" height="${ch + 8}" fill="#808080"/>`);
  chrome.push(`<rect x="${cx0}" y="${cy0 + 4}" width="${cw}" height="${ch}" fill="#ffffff"/>`);
  // colour palette along the bottom, with the current colours
  const py = cy0 + ch + 18;
  chrome.push(bevel(8, py, 44, 44, true));
  chrome.push(`<rect x="24" y="${py + 18}" width="20" height="20" fill="#ffffff" stroke="#000"/><rect x="14" y="${py + 8}" width="20" height="20" fill="#ff0000" stroke="#000"/>`);
  PALETTE.forEach((c, i) => {
    const px = 60 + (i % 14) * 24;
    const pyy = py + Math.floor(i / 14) * 22;
    chrome.push(bevel(px, pyy, 22, 20, true));
    chrome.push(`<rect x="${px + 3}" y="${pyy + 3}" width="16" height="14" fill="${c}"/>`);
  });
  const sy = H - 34;
  chrome.push(bevel(4, sy, W - 330, 28, true));
  chrome.push(`<text x="14" y="${sy + 19}" font-family="Inter" font-size="14" fill="#000">For Help, click Help Topics on the Help Menu.</text>`);
  chrome.push(bevel(W - 320, sy, 150, 28, true));
  chrome.push(`<text x="${W - 310}" y="${sy + 19}" font-family="Inter" font-size="14" fill="#000">${n.changes.length} change${n.changes.length === 1 ? "" : "s"}</text>`);
  chrome.push(bevel(W - 164, sy, 160, 28, true));
  chrome.push(`<text x="${W - 154}" y="${sy + 19}" font-family="Inter" font-size="14" fill="#000">${esc(n.sha)}</text>`);

  // ── the doodle ──
  const art: string[] = [];
  const day = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(new Date(n.at));
  // highlighter swipe behind the title, then the title itself
  art.push(`<path d="${wobblyLine(r, cx0 + 360, cy0 + 62, cx0 + cw - 360, cy0 + 58, 6)}" stroke="#ffff00" stroke-width="44" stroke-linecap="round" fill="none" opacity="0.9"/>`);
  art.push(`<text x="${cx0 + cw / 2}" y="${cy0 + 76}" font-family="Comic Neue" font-weight="700" font-size="54" fill="#ff0000" text-anchor="middle" transform="rotate(-2 ${cx0 + cw / 2} ${cy0 + 60})">PATCH NOTES!!</text>`);
  art.push(`<text x="${cx0 + cw / 2}" y="${cy0 + 112}" font-family="Comic Neue" font-weight="700" font-size="22" fill="#000080" text-anchor="middle">${esc(day)} · what changed in Dodo</text>`);

  const shown = n.changes.slice(0, MAX_BOXES);
  const dodoX = cx0 + cw / 2 - 10;
  const dodoY = cy0 + 140 + (ch - 140) / 2 - 10;
  art.push(dodoDoodle(r, dodoX, dodoY));

  if (!shown.length) {
    art.push(`<text x="${dodoX}" y="${dodoY + 200}" font-family="Comic Neue" font-weight="700" font-size="26" fill="#000" text-anchor="middle">tiny fixes behind the scenes :)</text>`);
  }

  // boxes: left column, right column, alternating, top to bottom
  const boxW = 370;
  const top = cy0 + 140;
  const rowsPerSide = Math.max(1, Math.ceil(shown.length / 2));
  const slotH = (ch - 150) / rowsPerSide;
  const boxH = Math.min(176, slotH - 40);
  shown.forEach((c, i) => {
    const left = i % 2 === 0;
    const row = Math.floor(i / 2);
    const bx = left ? cx0 + 26 + r() * 10 : cx0 + cw - boxW - 26 - r() * 10;
    const by = top + row * slotH + (slotH - boxH) / 2 + (r() - 0.5) * 10;
    const color = STAMP_COLOR[c.kind];
    // bucket fill a touch off from the outline, the way Paint fill + mouse outline never line up
    art.push(`<rect x="${f(bx + 6)}" y="${f(by + 6)}" width="${boxW - 10}" height="${f(boxH - 10)}" fill="${BOX_FILL[c.kind]}"/>`);
    art.push(`<path d="${wobblyBox(r, bx, by, boxW, boxH)}" stroke="#000" stroke-width="5" fill="none" stroke-linecap="round"/>`);
    // stamp
    const tilt = (r() - 0.5) * 16;
    const sx = bx + 14;
    const sy2 = by - 18;
    const stampW = LABEL[c.kind].stamp.length * 19 + 22;
    art.push(`<g transform="rotate(${f(tilt)} ${f(sx + stampW / 2)} ${f(sy2 + 18)})"><rect x="${f(sx)}" y="${f(sy2)}" width="${stampW}" height="38" fill="${color}" stroke="#000" stroke-width="3"/><text x="${f(sx + stampW / 2)}" y="${f(sy2 + 29)}" font-family="Comic Neue" font-weight="700" font-size="28" fill="#ffffff" text-anchor="middle">${LABEL[c.kind].stamp}</text></g>`);
    // words
    const big = boxH >= 150 ? 26 : 23;
    const maxChars = Math.floor((boxW - 36) / (big * 0.5));
    const headRows = c.detail ? 2 : Math.max(1, Math.floor((boxH - 52) / (big + 4)));
    const head = wrap(c.headline, maxChars, headRows);
    let ty = by + 38 + big;
    for (const line of head) {
      art.push(`<text x="${f(bx + 20)}" y="${f(ty)}" font-family="Comic Neue" font-weight="700" font-size="${big}" fill="#000">${esc(line)}</text>`);
      ty += big + 4;
    }
    if (c.detail) {
      const small = 19;
      const room = Math.floor((by + boxH - 14 - ty) / (small + 3)) + 1;
      const detailChars = Math.floor((boxW - 36) / (small * 0.49));
      for (const line of wrap(c.detail, detailChars, Math.max(0, Math.min(3, room)))) {
        art.push(`<text x="${f(bx + 20)}" y="${f(ty + 2)}" font-family="Comic Neue" font-size="${small}" fill="#202020">${esc(line)}</text>`);
        ty += small + 3;
      }
    }
    // arrow from Dodo's edge to the box's inner side
    const tx = left ? bx + boxW + 6 : bx - 6;
    const tyy = by + boxH / 2;
    const ang = Math.atan2(tyy - (dodoY + 10), tx - dodoX);
    // start just outside Dodo (body or head, whichever the line leaves last)
    const inside = (x: number, y: number) =>
      ((x - dodoX) / 118) ** 2 + ((y - dodoY - 20) / 98) ** 2 < 1 || ((x - dodoX - 70) / 62) ** 2 + ((y - dodoY + 70) / 58) ** 2 < 1 || Math.abs(y - dodoY - 120) < 35 && Math.abs(x - dodoX) < 70;
    let dist = 60;
    while (dist < 400 && inside(dodoX + Math.cos(ang) * dist, dodoY + 10 + Math.sin(ang) * dist)) dist += 6;
    dist += 14;
    const fx = dodoX + Math.cos(ang) * dist;
    const fy = dodoY + 10 + Math.sin(ang) * dist;
    art.push(arrow(r, fx, fy, tx, tyy, color));
  });

  if (n.changes.length > shown.length) {
    const more = n.changes.length - shown.length;
    art.push(`<text x="${dodoX}" y="${cy0 + ch - 12}" font-family="Comic Neue" font-weight="700" font-size="24" fill="#800080" text-anchor="middle" transform="rotate(3 ${dodoX} ${cy0 + ch - 20})">+ ${more} more (read below!!)</text>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${chrome.join("")}<g>${art.join("")}</g></svg>`;
}

export function patchPng(n: PatchNotes, timeZone?: string): Buffer {
  return Buffer.from(new Resvg(patchSvg(n, timeZone), { font: resvgFonts(), fitTo: { mode: "original" } }).render().asPng());
}
