# Use Dodo from ChatGPT, Claude and Gemini

You can talk to Dodo from the AI apps you already pay for (or don't). Ask ChatGPT "what gift ideas
did I save for mom?", tell Claude "log weight 178.6 at 7am in Dodo", or have Gemini "make a private
#trip-ideas channel and post this packing list in it". It all happens in your Discord server.

There are two separate things here:

1. **Using Dodo**: the app reads and changes things in Dodo and Discord. That's the **connector**.
2. **Changing Dodo's code**: a coding agent edits this repo and opens a pull request. Once it's
   merged, the server picks it up by itself within about 5 minutes (automatic updates, `/status`
   shows the version).

## What works on which plan (checked December 2026)

| App | Use Dodo (connector) | Change Dodo's code |
|---|---|---|
| **Claude**, any plan | ✅ Web, desktop and phone. Free plan: 1 custom connector, which is enough. [Claude docs](https://claude.com/docs/connectors/custom/remote-mcp) | ✅ **Claude Code** on Pro or Max, at claude.ai/code, on GitHub |
| **Gemini**, free | ✅ Web and phone, once added on the web. Needs a personal Google account, in the US, in English, with Gemini Apps Activity on. Gemini asks you before every change. [Google help](https://support.google.com/gemini/answer/17209137) | ✅ **Jules** (free: 15 tasks a day) at jules.google, on GitHub |
| **ChatGPT** | ⚠️ Depends on the plan. Custom MCP apps are added on the web at chatgpt.com/plugins. On **Business and Edu** (school) workspaces only admins, or members an admin allows, can add one, and it's off by default. Plus and Pro are reported to work but OpenAI's own pages disagree; Free and Go aren't listed. Try it: if **Add custom MCP server** isn't there, your plan doesn't have it. Phone use isn't supported yet. [OpenAI help](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) | ✅ **Codex**: Plus and Pro have Codex on the web, with GitHub. On Edu it's up to the school. Free and Go only have it in the desktop app. [Codex plans](https://developers.openai.com/codex/pricing) |

These change often. If a menu has moved, the app's own help page is the source of truth.

**ChatGPT through school (Cal State and other universities)?** That's usually **ChatGPT Edu**, a
school workspace, not a personal Plus plan. To check: click your name at the bottom left of
chatgpt.com. If you see your school's name as a workspace (or you sign in through your campus
login), it's Edu, and the school decides whether custom connections and Codex are allowed. If the
**Add custom MCP server** option is missing there, ask campus IT, or use Claude or Gemini for Dodo.

## Turn on the connector (once, about 5 minutes)

1. Google Cloud → [VM instances](https://console.cloud.google.com/compute/instances) → click your Dodo VM → **Edit** → tick **Allow HTTP traffic** and **Allow HTTPS traffic** → **Save**.
2. Click **SSH** on the VM and run:
   ```bash
   cd ~/dodo && bash deploy/enable-connector.sh
   ```
3. It prints your address, like `https://34-12-56-78.sslip.io/mcp`. It's safe to paste: nothing gets in without your OK.

## Connect each app

Every app does the same thing at the end: it opens a Dodo page with a **4-digit code**, and Dodo
DMs you the same code with an **Allow** button. Check the codes match, tap Allow, and the page
sends you back. That's the whole sign-in. No passwords, nothing to copy.

**Claude** (claude.ai, on a computer): **Customize → Connectors → Add custom connector** → name it
Dodo, paste the address → **Add** → **Connect**. It then works in the Claude phone app too. In a
chat, turn it on under **+ → Connectors** if it's off.

**Gemini** (gemini.google.com, on a computer): **Settings → Connected apps → Add a custom app** →
paste the address → **Next** and follow the steps. It then works in the Gemini phone app. Type
**@Dodo** in a chat to use it.

**ChatGPT** (chatgpt.com, on a computer): go to **chatgpt.com/plugins → + → Add custom MCP server**
→ name Dodo, paste the address, Authentication **OAuth** → accept the warning → **Create** →
install it. If you're asked to turn on **Developer mode** first, it's under **Settings → Apps →
Advanced**. In a chat, pick Dodo from the **+** menu.

## What you can ask

| Say | What Dodo does |
|---|---|
| "What gift ideas did I save for mom?" · "What did I say about retinol in November?" | `ask_dodo`: the same answer Dodo gives in a DM, with links |
| "Print my paper" · "Chart my weight" · "Turn on screen time" · "Tidy up the server" | `run_dodo`: runs the feature. Charts, PDFs and buttons land in your Discord DMs |
| "What commands does Dodo have?" · "How do check-ins and the recap fit together?" | `dodo_commands`: every command, option and setting, and how features feed each other |
| "Send my paper at 7am instead" · "Ask my weight at 8am" · "Turn off quote of the day" | `change_dodo`: works out which settings that means, checks them, and changes them |
| "What's in #inbox?" · "Read my last 10 quotes" | `read_channel` |
| "Post this in #trip-ideas" · "Make a private #budget-2027 channel under Money" | `post_message`, `create_channel` |
| "Save this conversation to Discord" · "Remind me Sunday 5pm to call grandma" | `save_to_discord`, `add_reminder` |
| "Send this list to my Discord" | `message_me`: a DM from Dodo, handy on your phone |
| "Is Dodo up to date?" | `dodo_status`: version, auto-updates, AI left today, connected apps |

What it can't do: see save-only channels or channels you can't open, delete anything, or act as
anyone but you. Everything an app changes is labelled "via ChatGPT" (or Claude, Gemini) in Discord.

## See and disconnect apps

`/status` in Discord lists every connected app, when it was last used, and its last few actions,
with a **Disconnect** button for each. Disconnecting works instantly. To connect again, add Dodo
again in the app.

## Ask an AI app to change Dodo itself

The connector can't edit Dodo's code, on purpose: code changes go through GitHub, where you can see
and undo them. Each app has a coding agent for that, and this repo has instructions they all read
(`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`):

- **Claude Code** (Claude Pro or Max): claude.ai/code → pick the `cvree/dodo` repo → say what you want.
- **Codex** (ChatGPT Plus or Pro): chatgpt.com/codex → connect GitHub → pick `cvree/dodo`.
- **Jules** (free with a Google account): jules.google → connect GitHub → pick `cvree/dodo`.

Each opens a pull request. Merge it on GitHub, and Dodo updates itself within about 5 minutes
(check with `/status`). Nothing goes live until you merge.

## Troubleshooting

| Problem | Fix |
|---|---|
| The sign-in page waits and no DM comes | In Discord, **Server Settings → Privacy** (or the server's name → **Privacy Settings**) → allow **Direct Messages** from server members. Then connect again. |
| "Too many sign-ins waiting" | Tap Allow or Deny on the DMs you have, or wait 10 minutes. |
| The app says it can't reach Dodo | `curl https://YOUR-ADDRESS/health` on the VM should say `ok`. If not: VM HTTP/HTTPS boxes (step 1), then `sudo systemctl status caddy`. |
| An app stopped working after a while | Disconnected in `/status`, or it hasn't been used in 60 days. Connect it again. |
| Your server's IP changed | Run `bash deploy/enable-connector.sh` again and re-add Dodo in each app with the new address. |
