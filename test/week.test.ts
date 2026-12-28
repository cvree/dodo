import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.js";
import { CheckinStore } from "../src/checkins.js";
import { matchIntent } from "../src/intents.js";
import { addDays } from "../src/life/schedule.js";
import { dayBounds } from "../src/timeline.js";
import { boardPng, boardSignature, boardSvg, boardText, collectWeek, plain, reminderTimes, weekRange, weekStart, wrap, type WeekInput } from "../src/week.js";
import { PlanStore, planWhen } from "../src/weekboard.js";

const tz = "America/Los_Angeles";
const start = "2026-12-28"; // a Monday
const bounds = Array.from({ length: 8 }, (_, k) => dayBounds(addDays(start, k), tz).from);
const T = (k: number, h: number, m = 0) => bounds[k]! + (h * 60 + m) * 60_000;
const NOW = T(2, 14); // Wednesday 2 PM

function input(over: Partial<WeekInput> = {}): WeekInput {
  return {
    start,
    today: "2026-12-30",
    now: NOW,
    timeZone: tz,
    bounds,
    people: [{ id: "cv", name: "cv", privateOk: true }],
    plans: [],
    reminders: [],
    commitments: [],
    birthdays: [],
    checkins: [],
    habits: [],
    forms: [],
    dodo: {},
    ...over,
  };
}

test("weeks start on Monday, and the range reads across months", () => {
  assert.equal(weekStart("2026-12-28"), "2026-12-28");
  assert.equal(weekStart("2027-01-03"), "2026-12-28"); // Sunday belongs to the week before
  assert.equal(weekStart("2026-12-31"), "2026-12-28");
  assert.equal(weekRange(start), "Dec 28 – Jan 3");
  assert.equal(weekRange("2027-01-04"), "Jan 4 – 10");
});

test("a weekly reminder due next Monday still shows this Monday, as sent", () => {
  const due = T(7, 19); // next Monday 7 PM
  assert.deepEqual(reminderTimes(due, "weekly", bounds[0]!, bounds[7]!), [T(0, 19)]);
  assert.deepEqual(reminderTimes(T(3, 9), null, bounds[0]!, bounds[7]!), [T(3, 9)]);
  assert.deepEqual(reminderTimes(T(9, 9), null, bounds[0]!, bounds[7]!), []);
  const board = collectWeek(input({ reminders: [{ id: 1, user_id: "cv", text: "Trash out", due_at: due, repeat: "weekly", status: "pending", public: true }] }));
  assert.equal(board.items.length, 1);
  assert.equal(board.items[0]!.day, "2026-12-28");
  assert.equal(board.items[0]!.done, true);
});

test("daily reminders and check-ins go in the every-day strip with this week's days", () => {
  const board = collectWeek(
    input({
      reminders: [{ id: 2, user_id: "cv", text: "Stretch", due_at: T(3, 7, 30), repeat: "daily", status: "pending", public: true }],
      checkins: [{ user_id: "cv", id: "weight", name: "Weight", emoji: "⚖️", at: "08:00", private: false, doneDays: ["2026-12-21", "2026-12-28", "2026-12-30"] }],
    }),
  );
  assert.equal(board.items.length, 0);
  const weight = board.tracks.find((t) => t.label === "Weight")!;
  assert.deepEqual(weight.done, ["2026-12-28", "2026-12-30"]); // last week's log doesn't count
  const stretch = board.tracks.find((t) => t.label === "Stretch")!;
  assert.deepEqual(stretch.done, ["2026-12-28", "2026-12-29", "2026-12-30"]); // Wednesday 7:30 AM already went out
  assert.match(boardText(board, NOW), /⚖️ Weight 8 AM 2\/7/);
  assert.doesNotMatch(boardText(board, NOW), /streak/i);
});

test("private things stay off a shared board unless their person says yes", () => {
  const two = [
    { id: "cv", name: "cv", privateOk: false },
    { id: "sam", name: "Sam Lee", privateOk: false },
  ];
  const stuff = {
    reminders: [
      { id: 3, user_id: "cv", text: "Pharmacy", due_at: T(4, 10), repeat: null, status: "pending", public: false },
      { id: 4, user_id: "cv", text: "Team lunch", due_at: T(4, 12), repeat: null, status: "pending", public: true },
    ],
    checkins: [{ user_id: "cv", id: "journal", name: "One line a day", emoji: "📓", at: "21:30", private: true, doneDays: [] }],
    forms: [{ user_id: "sam", id: "weekly", name: "Relationship weekly check-in", emoji: "💞", every: "weekly" as const, day: 6, hour: 10 }],
    commitments: [{ user_id: "sam", key: "cal:1", day: "2026-12-31", at: T(3, 15), text: "Therapy", source: "calendar", public: false }],
    plans: [{ id: 1, user_id: "sam", day: "2027-01-02", minutes: 600, text: "Hike", done: 0 }],
  };
  const shared = collectWeek(input({ people: two, ...stuff }));
  const texts = shared.items.map((i) => i.text);
  assert.deepEqual(texts.sort(), ["Hike", "Team lunch"]);
  assert.equal(shared.tracks.length, 0);
  // Names show because two people have things on it.
  assert.equal(shared.items.find((i) => i.text === "Hike")!.who, "Sam");

  const samSaysYes = collectWeek(input({ people: [two[0]!, { ...two[1]!, privateOk: true }], ...stuff }));
  assert.ok(samSaysYes.items.some((i) => i.text === "Therapy"));
  assert.ok(samSaysYes.items.some((i) => i.text === "Relationship weekly check-in" && i.day === "2027-01-02"));
  assert.ok(!samSaysYes.items.some((i) => i.text === "Pharmacy"));
});

test("a calendar event and the #today post about it show once, with the calendar's time", () => {
  const board = collectWeek(
    input({
      commitments: [
        { user_id: "cv", key: "post:1", day: "2026-12-31", at: null, text: "Dentist", source: "post", public: true },
        { user_id: "cv", key: "cal:9", day: "2026-12-31", at: T(3, 15, 30), text: "Dentist cleaning", source: "calendar", public: false },
      ],
      birthdays: [{ name: "Mom", month: 1, day: 2 }],
    }),
  );
  const thu = board.items.filter((i) => i.day === "2026-12-31");
  assert.equal(thu.length, 1);
  assert.equal(thu[0]!.kind, "event");
  assert.equal(thu[0]!.at, T(3, 15, 30));
  assert.ok(board.items.some((i) => i.kind === "birthday" && i.day === "2027-01-02" && i.text === "Mom's birthday"));
  assert.equal(board.items[0]!.who, undefined); // one person: no names
});

test("weekly and monthly habits land on their day; forms on theirs; Dodo's Sunday things too", () => {
  const board = collectWeek(
    input({
      habits: [
        { user_id: "cv", id: "home-reset", name: "Weekly Home Reset", emoji: "🏠", cadence: "weekly", dueDays: ["2027-01-03"], doneDays: [] },
        { user_id: "cv", id: "budget", name: "Monthly Budget", emoji: "💸", cadence: "monthly", dueDays: ["2027-01-01"], doneDays: ["2027-01-01"] },
        { user_id: "cv", id: "hydration", name: "Hydration", emoji: "💧", cadence: "daily", dueDays: [], doneDays: ["2026-12-29"] },
      ],
      forms: [{ user_id: "cv", id: "intimacy", name: "Intimacy form", emoji: "🌹", every: "monthly", day: 1, hour: 10 }],
      dodo: { review: { weekday: 0, hour: 18 }, tidy: { weekday: 0, hour: 18 }, recapFor: ["cv"] },
    }),
  );
  const on = (d: string) => board.items.filter((i) => i.day === d).map((i) => i.text);
  assert.deepEqual(on("2027-01-01").sort(), ["Intimacy form", "Monthly Budget"]);
  assert.equal(board.items.find((i) => i.text === "Monthly Budget")!.done, true);
  assert.deepEqual(on("2027-01-03").sort(), ["Server tidy-up", "Weekly Home Reset", "Weekly review + your recap"]);
  assert.equal(board.tracks[0]!.label, "Hydration");
});

test("the message fits in one Discord post even on a packed week, folding past days first", () => {
  const plans = Array.from({ length: 120 }, (_, k) => ({ id: k, user_id: "cv", day: addDays(start, k % 7), minutes: 480 + k, text: `Plan number ${k} with a fairly long description`, done: 0 }));
  const board = collectWeek(input({ plans }));
  const text = boardText(board, NOW);
  assert.ok(text.length <= 1900, `too long: ${text.length}`);
  assert.match(text, /-# Mon 28\n-# \d+ things/);
  assert.match(text, /\+\d+ more/);
  assert.match(text, /__\*\*Wed 30 · today\*\*__/);
});

test("the signature changes when a thing passes or is added, not otherwise", () => {
  const b = collectWeek(input({ plans: [{ id: 1, user_id: "cv", day: "2026-12-30", minutes: 15 * 60, text: "Call", done: 0 }] }));
  assert.equal(boardSignature(b, NOW), boardSignature(b, NOW + 60_000));
  assert.notEqual(boardSignature(b, NOW), boardSignature(b, T(2, 15, 1)));
  const more = collectWeek(input({ plans: [{ id: 1, user_id: "cv", day: "2026-12-30", minutes: 15 * 60, text: "Call", done: 0 }, { id: 2, user_id: "cv", day: "2026-12-31", minutes: null, text: "Gym", done: 0 }] }));
  assert.notEqual(boardSignature(b, NOW), boardSignature(more, NOW));
});

test("the picture draws: no emoji (they'd be boxes), text escaped, today marked", () => {
  assert.equal(plain("🎉 New Year's Day ✨"), "New Year's Day");
  assert.deepEqual(wrap("Lunch with mom at the taco place downtown", 15, 2), ["Lunch with mom", "at the taco…"]);
  const board = collectWeek(input({ plans: [{ id: 1, user_id: "cv", day: "2026-12-31", minutes: 1080, text: "Gym <with> Sam & co 🏋️", done: 0 }] }));
  const svg = boardSvg(board, { timeZone: tz, now: NOW, hint: true });
  assert.match(svg, /WED 30 · TODAY/);
  assert.match(svg, /Gym &lt;with&gt; Sam<\/text>.*&amp; co/);
  assert.match(svg, /gym thu 6pm/);
  const png = boardPng(board, { timeZone: tz, now: NOW });
  assert.equal(png.subarray(1, 4).toString(), "PNG");
});

test("plans typed into the board are stored per server and day", () => {
  const store = new Store(":memory:");
  const plans = new PlanStore(store.db);
  const id = plans.add({ guild_id: "g", user_id: "cv", day: "2026-12-31", minutes: 18 * 60, text: "Gym" });
  plans.add({ guild_id: "g", user_id: "cv", day: "2027-01-09", minutes: null, text: "Trip" });
  plans.add({ guild_id: "other", user_id: "cv", day: "2026-12-31", minutes: null, text: "Elsewhere" });
  assert.deepEqual(plans.between("g", start, "2027-01-03").map((p) => p.text), ["Gym"]);
  plans.setDone(id, true);
  assert.equal(plans.get(id)!.done, 1);
  plans.remove(id);
  assert.equal(plans.get(id), null);
  assert.equal(planWhen("2026-12-31", 18 * 60), "**Thu 31** at 6 PM");
  assert.equal(planWhen("2027-01-09", null), "**Sat 9**");
});

test("repeating reminders are found even when their next time is past the week", () => {
  const store = new Store(":memory:");
  const plans = new PlanStore(store.db);
  store.addReminder({ guild_id: "g", user_id: "cv", channel_id: "c", text: "Weekly", due_at: T(7, 9), repeat: "weekly", source_message_id: null });
  store.addReminder({ guild_id: "g", user_id: "cv", channel_id: "c", text: "Later", due_at: T(7, 9), repeat: null, source_message_id: null });
  store.addReminder({ guild_id: "g", user_id: "cv", channel_id: "c", text: "Thursday", due_at: T(3, 9), repeat: null, source_message_id: null });
  assert.deepEqual(plans.remindersFor("g", ["cv"], bounds[0]!, bounds[7]!).map((r) => r.text).sort(), ["Thursday", "Weekly"]);
});

test("changes with a day tell the board to repaint", () => {
  const store = new Store(":memory:");
  const seen: string[] = [];
  store.onDayChange = (g) => seen.push(g);
  const id = store.addReminder({ guild_id: "g1", user_id: "u", channel_id: "c", text: "x", due_at: T(3, 9), repeat: null, source_message_id: null });
  store.finishReminder(id);
  store.setBirthday("g2", "Mom", 1, 2, "u", null);
  store.logSystem("g3", "u", "hydration", "2026-12-30", "done");
  const ck = new CheckinStore(store.db);
  ck.onChange = (g) => seen.push(`ck:${g}`);
  ck.log({ guild_id: "g4", user_id: "u", tracker_id: "weight", day: "2026-12-30", value: 180, text: null, unit: "lb", taken_at: null, logged_at: NOW, source: "dm" });
  assert.deepEqual(seen, ["g1", "g1", "g2", "g3", "ck:g4"]);
});

test("plain words open your week or bring back the live channel", () => {
  assert.deepEqual(matchIntent("what's on this week"), { command: "calendar", sub: "week" });
  assert.deepEqual(matchIntent("show this week's plans"), { command: "calendar", sub: "week" });
  assert.deepEqual(matchIntent("make the weekly calendar channel"), { command: "calendar", sub: "board" });
  assert.deepEqual(matchIntent("bring back the week board"), { command: "calendar", sub: "board" });
});
