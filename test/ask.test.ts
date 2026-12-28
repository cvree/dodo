import { test } from "node:test";
import assert from "node:assert/strict";
import { addWish, fromAi, guessKind, relatedQuery, shapeIn, understand, understandPrompt, WISHLIST_WORDS } from "../src/ask.js";
import { answerQuestion, relatedBlock } from "../src/answer.js";
import { CATALOG, CHANGEABLE, FEATURES, catalogText, changeWords, connections, featuresIn, mapText, parseCommandText, validateCall } from "../src/catalog.js";
import { describeCall } from "../src/intents.js";
import { NeedsTap, collectCommand, optionsFor, payloadText } from "../src/surface.js";
import { FakeBrain, addMessage, freshStore } from "./helpers.js";

// ───────── the catalog ─────────

test("the catalog has every typed command, and every setting is a real one", () => {
  const paths = new Set(CATALOG.map((e) => e.path));
  for (const p of ["/dodo", "/checkin time", "/printout schedule", "/server tidy settings", "/checkin life checkins", "/status"]) assert.ok(paths.has(p), p);
  for (const p of CHANGEABLE) assert.ok(paths.has(p), `setting ${p} isn't a command`);
  for (const e of CATALOG) if (e.changeable) assert.ok(!/forget|remove|undo|transfer|archive/.test(e.path), `${e.path} deletes things`);
  assert.ok(CATALOG.find((e) => e.path === "/server mode")!.admin);
  assert.ok(!CATALOG.find((e) => e.path === "/checkin time")!.admin);
});

test("features only name real commands and real features", () => {
  const paths = new Set(CATALOG.map((e) => e.path));
  const keys = new Set(FEATURES.map((f) => f.key));
  for (const f of FEATURES) {
    for (const c of f.commands) assert.ok(paths.has(c), `${f.key}: ${c}`);
    for (const k of f.feeds) assert.ok(keys.has(k), `${f.key} feeds unknown ${k}`);
  }
  const paper = connections("paper");
  assert.ok(paper.fedBy.some((f) => f.key === "checkins"));
  assert.ok(connections("checkins").feeds.some((f) => f.key === "recap"));
});

test("the AI's reference covers every command and the map reads without AI", () => {
  const text = catalogText();
  for (const e of CATALOG) assert.ok(text.includes(e.path), e.path);
  assert.match(text, /\/checkin time what at — .*\[setting\]/);
  assert.match(text, /every_day\(evening\|morning\|off\)/);
  const map = mapText();
  assert.match(map, /Daily check-ins\*\* → .*Weekly recap/);
  assert.ok(map.length < 1990);
});

test("words name the features they're about", () => {
  const keys = (t: string) => featuresIn(t).map((f) => f.key);
  assert.deepEqual(keys("how do my check-ins get into the paper").sort(), ["checkins", "paper"]);
  assert.ok(keys("what does /screentime goal do").includes("screen"));
});

test("typed commands parse into calls, and back", () => {
  for (const t of ["/printout now day:yesterday", "/checkin time what:weight at:8am", "/server tidy settings quiet_days:30 auto:true", "/status", "/games limit minutes:90"]) {
    const call = parseCommandText(t);
    assert.ok(call, t);
    assert.equal(describeCall(call), t.replace("auto:true", "auto:true"));
  }
  assert.equal(parseCommandText("/printout now nope:1"), null);
  assert.equal(parseCommandText("/nothing"), null);
  assert.equal(parseCommandText("print my paper"), null);
  assert.deepEqual(parseCommandText('/birthdays add name:"Mom" date:"March 3"'), { command: "birthdays", sub: "add", options: { name: "Mom", date: "March 3" } });
});

test("calls are checked before anything runs", () => {
  const ok = validateCall({ command: "games", sub: "limit", options: { minutes: "90" } }, { onlyChangeable: true });
  assert.ok(ok.ok && ok.call.options!.minutes === 90);
  assert.equal(validateCall({ command: "games", sub: "limit", options: { minutes: 9000 } }).ok, false);
  assert.equal(validateCall({ command: "printout", sub: "schedule", options: { every_day: "noon" } }).ok, false);
  assert.equal(validateCall({ command: "checkin", sub: "time", options: { what: "weight" } }).ok, false, "at is required");
  assert.equal(validateCall({ command: "screentime", sub: "forget" }, { onlyChangeable: true }).ok, false, "never delete from words");
  assert.equal(validateCall({ command: "games", sub: "limit", options: { minutes: 5, bogus: 1 } }).ok, false);
  const ch = validateCall({ command: "checkin", sub: "where", options: { what: "weight", channel: "#skin-track" } }, { resolveChannel: (n) => (n === "skin-track" ? "123456789012345678" : null) });
  assert.ok(ch.ok && ch.call.options!.channel === "123456789012345678");
  assert.equal(validateCall({ command: "checkin", sub: "where", options: { what: "weight", channel: "#nope" } }, { resolveChannel: () => null }).ok, false);
  const tidy = validateCall({ command: "server", group: "tidy", sub: "settings", options: { auto: "yes", quiet_days: "30" } });
  assert.ok(tidy.ok && tidy.call.options!.auto === true && tidy.call.options!.quiet_days === 30);
});

test("changes read the way a person would say them", () => {
  assert.equal(changeWords({ command: "checkin", sub: "time", options: { what: "weight", at: "8am" } }), "Ask your **weight** check-in at **8am**");
  assert.equal(changeWords({ command: "printout", sub: "schedule", options: { every_day: "morning" } }), "Send your paper every **morning**");
  assert.equal(changeWords({ command: "printout", sub: "schedule", options: { every_day: "off" } }), "Stop sending your paper every day");
  assert.equal(changeWords({ command: "screentime", sub: "goal", options: { hours: 3, minutes: 30 } }), "Set your screen time goal to **3h 30m** a day");
  assert.equal(changeWords({ command: "games", sub: "limit", options: { minutes: 0 } }), "Turn off the long-session DM");
  for (const e of CATALOG.filter((x) => x.changeable)) assert.ok(!changeWords(e.call).startsWith("Run "), `${e.path} has no plain words`);
});

// ───────── working out what's meant ─────────

test("the free guess tells the kinds of question apart", () => {
  const k = (t: string) => guessKind(t).kind;
  assert.equal(k("how do my check-ins and the paper work together?"), "about");
  assert.equal(k("how does the recap use my check-ins"), "about");
  assert.equal(k("what does /printout why do"), "about");
  assert.equal(k("how do the commands connect"), "about");
  assert.equal(k("move my weight check-in to 8am"), "change");
  assert.equal(k("send my paper in the morning and ask weight at 8am"), "change");
  assert.equal(k("find everything related to my skin routine"), "explore");
  assert.equal(k("anything similar to that ramen place"), "explore");
  assert.equal(k("when did I start retinol?"), "find");
  assert.equal(k("lol nice"), "chat");
  assert.equal(guessKind("how do the commands connect").sure, true);
  assert.equal(guessKind("move my weight check-in to 8am").sure, false, "changes always get the AI look, to fill the options");
});

test("the shape of answer comes from the words", () => {
  assert.equal(shapeIn("compare the two gyms"), "compare");
  assert.equal(shapeIn("how do i set up screen time"), "steps");
  assert.equal(shapeIn("my skin history"), "timeline");
  assert.equal(shapeIn("summarize my gift ideas"), "summary");
  assert.equal(shapeIn("give me the link to that post"), "links");
  assert.equal(shapeIn("list my gift ideas"), "list");
  assert.equal(shapeIn("when is mom's birthday"), null);
});

test("the AI's changes are kept only when they're real settings with sane values", () => {
  const { u, refused } = fromAi(
    {
      kind: "change",
      shape: "list",
      topic: "paper and weight",
      related: ["Morning", "morning", "x", "weigh-in"],
      changes: [
        { path: "/printout schedule", options: [{ name: "every_day", value: "morning" }] },
        { path: "/checkin time", options: [{ name: "what", value: "weight" }, { name: "at", value: "8am" }] },
        { path: "/screentime forget", options: [] },
        { path: "/make coffee", options: [] },
      ],
      wish: "",
    },
    () => null,
  );
  assert.equal(u.kind, "change");
  assert.deepEqual(u.changes, [
    { command: "printout", sub: "schedule", options: { every_day: "morning" } },
    { command: "checkin", sub: "time", options: { what: "weight", at: "8am" } },
  ]);
  assert.deepEqual(u.related, ["morning", "weigh-in"]);
  assert.equal(refused.length, 2);
  // Nothing usable: a change becomes a wish (or an explanation).
  assert.equal(fromAi({ kind: "change", changes: [], wish: "put gym days on the paper" }).u.kind, "wish");
  assert.equal(fromAi({ kind: "change", changes: [] }).u.kind, "about");
  assert.equal(fromAi({ kind: "nonsense" }).u.kind, "find");
});

test("understand: sure questions skip the AI, the rest get one look, and a broken reply falls back", async () => {
  const silent = new FakeBrain(() => {
    throw new Error("should not be called");
  });
  assert.equal((await understand(silent, "how do the commands connect")).by, "rules");

  const brain = new FakeBrain(() =>
    JSON.stringify({ kind: "explore", shape: "list", topic: "skin routine", related: ["retinol", "spf", "acne"], changes: [], wish: "" }),
  );
  const u = await understand(brain, "find everything related to my skin routine", { checkins: ["weight"], channels: ["skin-track"] });
  assert.equal(u.kind, "explore");
  assert.deepEqual(u.related, ["retinol", "spf", "acne"]);
  assert.match(brain.sentText(), /#skin-track/);
  assert.match(brain.sentText(), /\/checkin time what at=?/);

  const broken = new FakeBrain(() => "not json");
  const f = await understand(broken, "when did I start retinol?");
  assert.equal(f.kind, "find");
  assert.equal(f.by, "rules");

  const quiet = await understand(silent, "when did I start retinol?", { useAi: false });
  assert.equal(quiet.by, "rules");
});

test("the understanding prompt lists only settings, never deletes", () => {
  const p = understandPrompt("change stuff");
  assert.match(p, /\/printout schedule/);
  assert.doesNotMatch(p, /\/screentime forget|\/server transfer|\/checkin remove/);
});

test("related words widen the search without repeating the question", () => {
  assert.equal(relatedQuery("my skin routine", ["skincare", "retinol cream", "skin"]), '"skincare"* OR "retinol"* OR "cream"*');
  assert.equal(relatedQuery("x", []), "");
});

// ───────── answers with what's close by ─────────

const base = {
  guildId: "g",
  asker: "Sam",
  aiChannels: ["c1"],
  saveOnlyChannels: [],
  hiddenChannels: [],
  channelNames: new Map([["c1", "skin-track"]]),
  reminders: [],
  timeZone: "America/Los_Angeles",
};

test("closely related posts come under the answer, and the answer follows the asked shape", async () => {
  const s = freshStore();
  addMessage(s, "c1", "Started retinol on Monday, twice a week");
  addMessage(s, "c1", "SPF 50 every morning, the Beauty of Joseon one");
  addMessage(s, "c1", "Totally unrelated: pasta night");
  const brain = new FakeBrain(() => "- Retinol twice a week [1]");
  const r = await answerQuestion(brain, s, { ...base, question: "my retinol routine", shape: "list", related: ["spf", "sunscreen"] });
  assert.match(r.text, /Retinol twice a week \[\[1/);
  assert.equal(r.related.length, 1);
  assert.match(r.related[0]!.label, /^#skin-track · .* · SPF 50 every morning/);
  assert.match(String(brain.calls[0]!.system), /bulleted list/);
  assert.match(brain.sentText(), /\(related, not a direct match\)/);
  assert.doesNotMatch(brain.sentText(), /pasta/);
});

test("explore answers group by theme and offer everything not cited", async () => {
  const s = freshStore();
  addMessage(s, "c1", "retinol week 1, a bit dry");
  addMessage(s, "c1", "retinol week 2, better");
  addMessage(s, "c1", "moisturizer: CeraVe PM at night");
  const brain = new FakeBrain(() => "**Retinol** week 1 dry [1], better by week 2 [2].");
  const r = await answerQuestion(brain, s, { ...base, question: "everything about retinol", explore: true, related: ["moisturizer"] });
  assert.match(String(brain.calls[0]!.system), /group what you found by theme/);
  assert.equal(r.related.length, 1, "the uncited moisturizer post is offered");
  assert.match(r.related[0]!.label, /moisturizer/);
});

test("the related block fits in what's left of a message", () => {
  const items = Array.from({ length: 6 }, (_, n) => ({ label: `#c · Dec ${n} · thing ${n}`, url: `https://discord.com/channels/g/c/${n}` }));
  const block = relatedBlock(items, 200);
  assert.ok(block.length <= 200);
  assert.match(block, /^\n\n\*\*Closely related\*\*\n• \[/);
  assert.equal(relatedBlock(items, 40), "");
  assert.equal(relatedBlock([], 1000), "");
});

// ───────── wishes and running without a reply ─────────

test("wishes keep the newest 50 and skip an exact repeat", () => {
  let list = addWish([], { at: 1, user: "u", text: "gym days on the paper" });
  list = addWish(list, { at: 2, user: "u", text: "Gym days on the paper" });
  assert.equal(list.length, 1);
  for (let n = 0; n < 60; n++) list = addWish(list, { at: n, user: "u", text: `wish ${n}` });
  assert.equal(list.length, 50);
  assert.ok(WISHLIST_WORDS.test("my wishlist"));
  assert.ok(WISHLIST_WORDS.test("what have i asked for"));
});

test("a collected command keeps every reply as text, and forms need a tap", async () => {
  const guild = { id: "g", client: {}, channels: { cache: new Map() } } as never;
  const member = { user: { id: "u1" }, permissions: { has: () => true } } as never;
  const run = collectCommand(guild, member, "games", optionsFor({ command: "games", sub: "limit", options: { minutes: 90 } }, guild));
  assert.equal(run.interaction.options.getInteger("minutes"), 90);
  await run.interaction.deferReply({ ephemeral: true });
  await run.interaction.editReply({ content: "⏳ working" });
  await run.interaction.editReply({ content: "🎮 I'll DM you after 90 minutes." });
  await run.interaction.followUp({ embeds: [{ data: { title: "Limit", description: "90 min" } }] } as never);
  assert.equal(run.done(), "🎮 I'll DM you after 90 minutes.\nLimit\n90 min");
  await assert.rejects(() => run.interaction.showModal({} as never), NeedsTap);
  assert.equal(payloadText({ files: [1] } as never), "(sent a file)");
});
