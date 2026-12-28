# Working on Dodo (for Claude Code, Codex, Jules, Gemini and any coding agent)

Dodo is a personal Discord bot for one household server: it files everything people post, answers
questions about it, runs reminders and daily check-ins, prints a daily paper, and more. TypeScript,
discord.js 14, Gemini API (`@google/genai`), `node:sqlite`, MCP connector. Read `README.md` for the
features and `docs/SETUP.md` for how it runs.

## Check your work
```bash
npm ci
npm run typecheck
npm test          # node:test, everything in test/*.test.ts; must all pass
npm run build
```
CI runs the same on every pull request. Add tests next to the feature (`test/<area>.test.ts`);
keep pure logic in its own module so it can be tested without Discord.

## How changes go live
Open a pull request against `main`. **Nothing goes live until the owner merges it.** After a merge,
the server (a 1 GB Google Cloud VM) pulls `main` within about 5 minutes, builds, restarts and rolls
back if the new version crashes (`deploy/auto-update.sh`). `/status` in Discord shows the running
version. So: never push to `main` directly, and keep `main` always deployable.

## Where things are
- `src/bot.ts`: the Discord side (events, buttons, commands, the connector backend).
- `src/commands.ts`: the 14 slash commands. `src/intents.ts`: plain words → commands (`matchIntent`
  rules, `PANEL` buttons for `/dodo`). `src/surface.ts`: run one handler from a slash command, a
  button or a DM.
- `src/connector.ts` + `src/oauth.ts`: the MCP connector that ChatGPT, Claude and Gemini use, with
  sign-in approved by the owner in Discord DMs. Tools are listed in `TOOL_NAMES`; see `docs/ai-apps.md`.
- `src/db.ts`: the SQLite store. Add tables with `CREATE TABLE IF NOT EXISTS`; never drop data.
- `src/life/`, `src/paper/`: the 52 life systems and the Dodo Daily paper.

## The owner's rules (follow these)
- **Plain words first.** Every everyday feature should run from plain words: add a rule in
  `src/intents.ts` (and a `PANEL` button if it's everyday). Nothing that deletes runs from words.
- **Every new role or feature gets a button-based setup card**, not a plain "X is on" DM, and a
  chapter or step in `/guide` (`src/guide.ts`).
- **No streaks anywhere.** Show "x/7 this week" instead.
- **Privacy between members.** Answers in shared channels only use what everyone there can see;
  private things (food, screen time, games, calendar) only in DMs. The connector never reads
  save-only channels.
- **Keep the server stable.** Respect the owner's own categories and channel order; never delete
  channels or messages without an explicit tap; everything undoable.
- **Friendly, not overwhelming.** Short, plain-English messages, reminders easy to change.
- The box has 1 GB of RAM and a slow disk: no big new dependencies, batch SQLite writes, don't
  block the event loop with long synchronous work.
- Never commit secrets or `.env`. New settings go in `.env.example` with a comment and in
  `src/config.ts`, and must be optional (Dodo has to start without them).

## Writing style for anything people read
Plain words, full sentences, no jargon. Docs say exactly where to tap.
