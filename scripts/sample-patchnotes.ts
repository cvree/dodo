// Preview the #patch-notes picture without Discord: npx tsx scripts/sample-patchnotes.ts [out-folder]
// Uses the real commit titles of the last few merges on this checkout.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildNotes, notesText, patchPng } from "../src/patchnotes.js";
import { changesSince, readVersion } from "../src/version.js";

const out = process.argv[2] ?? "patchnotes-preview";
mkdirSync(out, { recursive: true });
const cur = readVersion();
const sha = cur?.sha ?? "0000000";
const real = cur ? changesSince(`${sha}~6`, sha) : [];
const cases: Record<string, string[]> = {
  latest: real.length ? real : ["Ask Dodo anything: it works out what you mean"],
  one: ["Fix the printout spilling onto a second page"],
  busy: [...real, "Fix birthdays showing a day late", "Make the week board faster", "Patch notes: an MS Paint drawing of every update in #patch-notes"],
};
for (const [name, titles] of Object.entries(cases)) {
  const n = buildNotes(sha, titles);
  writeFileSync(join(out, `${name}.png`), patchPng(n));
  writeFileSync(join(out, `${name}.txt`), notesText(n));
  console.log(`${name}: ${n.changes.length} changes → ${join(out, `${name}.png`)}`);
}
