# Ask Dodo anything

Ask in a DM, in #ask, by @-ing Dodo, with `/dodo say:`, or from the guide's "Ask Dodo something" button.

## What Dodo works out first

Before searching or running anything, Dodo decides what kind of answer you want (`src/ask.ts`):

| You say | Dodo hears | You get |
|---|---|---|
| "print my paper", "turn on screen time" | **do** | It runs (plain-word rules in `src/intents.ts`, same as before) |
| "when did I start retinol?" | **find** | One short answer with the dated link, plus a couple of related posts |
| "everything related to my skin routine" | **explore** | Grouped by theme, every related post, and your matching Instagram saves |
| "how do my check-ins get into the paper?" | **about** | An explanation from the real command list, with ▶ buttons for commands worth trying |
| "send my paper in the morning and ask weight at 8am" | **change** | A card listing each change in plain words, then **Do all** |
| "put my gym days on the paper" | **wish** | No setting does that, so it goes on the wishlist ("my wishlist" shows it) |

It also picks the **shape**: one line, a list, numbered steps, a timeline, a comparison, a summary, or mostly links. Words like "list", "compare", "steps", "history" or "summarize" decide it; otherwise the AI does.

Free word rules go first. Questions that need more get one quick AI look (skipped when the day's AI is nearly used up), which also suggests related search words and drafts any changes.

## Closely related

Search runs twice: once for your words, once for related words (synonyms, parts, brands, people). Posts that match only the related words come under the answer as **Closely related**, with channel, date and a jump link. In answers only you can see, your Instagram saves are searched by meaning too.

## Commands and how they connect

`src/catalog.ts` is built from the real slash command definitions, so it can't drift from what Discord shows. On top it has a hand-written map of what each feature reads and feeds (check-ins → recap, paper, your day, charts; calendar → paper, your day, answers…). Tap **🧭 How it all connects** on any answer about Dodo for the whole map.

## Changing settings by asking

Only real settings can be changed from words (`CHANGEABLE` in `src/catalog.ts`): check-in on/off/time/where, life systems on/off and where their check-ins go, paper schedule/edition/channels, screen time on/off/goal, game time on/off/limit, recap sharing/channel, birthdays, calendar, and (admins only) server tidy settings, pins and channel modes. Nothing that deletes, forgets, undoes or moves messages.

Every change the AI drafts is checked against the command's real options (choices, number ranges, required options, channels you can see) before the card shows, again when you tap, and against your permissions. Nothing changes until you tap **Do it**.

`applyCalls(guild, member, calls)` in `src/bot.ts` runs the same checks with no Discord reply needed, for connected assistants.
