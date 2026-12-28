import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNotes, kindOf, notesText, patchPng, patchSvg, splitTitle, wrap } from "../src/patchnotes.js";
import { legacyName, matchIntent, permissionFor } from "../src/intents.js";
import { fontFiles } from "../src/fonts.js";

test("each change is sorted into new, fixed or better", () => {
  assert.equal(kindOf("Fix birthdays showing a day late"), "fixed");
  assert.equal(kindOf("Dodo no longer answers its own messages"), "fixed");
  assert.equal(kindOf("Make the week board faster"), "better");
  assert.equal(kindOf("Plain words run Dodo, and 29 commands become 13 plus a /dodo panel"), "new");
  assert.equal(kindOf("Ask Dodo anything: it works out what you mean"), "new");
});

test("titles split into a short name and the detail", () => {
  assert.deepEqual(splitTitle("Ask Dodo anything: it works out what you mean (#24)"), { headline: "Ask Dodo anything", detail: "it works out what you mean" });
  assert.deepEqual(splitTitle("Merge Instagram saves library (#21) into main; fit /saves into the panel"), { headline: "Instagram saves library", detail: "fit /saves into the panel" });
  assert.equal(splitTitle("Deploy merges automatically, with rollback").detail, "");
});

test("notes run oldest first, drop merge noise and repeats", () => {
  const n = buildNotes("abc1234", [
    "Merge Instagram saves library (#21) into main; fit /saves into the panel",
    "Merge branch 'main' into claude/x",
    "Instagram saves library: import, folders and search",
    "Fix the printout",
  ]);
  assert.deepEqual(n.changes.map((c) => c.headline), ["Fix the printout", "Instagram saves library"]);
  assert.equal(n.changes[0]!.kind, "fixed");
});

test("the words fit one Discord message, even for a huge update", () => {
  const titles = Array.from({ length: 60 }, (_, i) => `Change number ${i}: ${"a long explanation ".repeat(12)}`);
  const text = notesText(buildNotes("abc1234", titles, Date.UTC(2026, 11, 28, 20)));
  assert.ok(text.length <= 2000, `${text.length}`);
  assert.match(text, /Patch notes, Monday, December 28/);
  assert.match(text, /…and \d+ more\./);
  assert.match(notesText(buildNotes("abc1234", [])), /behind-the-scenes/);
});

test("wrap keeps lines short and marks a cut", () => {
  assert.deepEqual(wrap("one two three four five six", 9, 2), ["one two", "three…"]);
  assert.deepEqual(wrap("short", 20, 3), ["short"]);
});

test("the drawing is an MS Paint window with one box per change", () => {
  const n = buildNotes("abc1234", ["Edit five", "Edit four", "Edit three", "Edit two", "Edit one", "Ask Dodo anything: answers", "Make search faster", "Fix the printout"]); // newest first, like git log
  const svg = patchSvg(n);
  assert.match(svg, /patch_notes_abc1234\.bmp - Paint/);
  assert.match(svg, />FIXED</);
  assert.match(svg, />BETTER</);
  assert.match(svg, /\+ 2 more/);
  assert.equal(patchSvg(n), svg, "same version, same wobble");
  assert.ok(fontFiles().some((f) => f.endsWith("ComicNeue-Bold.ttf")));
  const png = patchPng(n);
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.ok(png.length > 20_000);
});

test("/server patchnotes is an admin command, and plain words reach it", () => {
  assert.equal(legacyName({ command: "server", sub: "patchnotes" }), "patchnotes");
  assert.equal(permissionFor("patchnotes"), "ManageChannels");
  assert.deepEqual(matchIntent("post the patch notes"), { command: "server", sub: "patchnotes" });
});
