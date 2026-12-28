import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { COLLECTIONS } from "./collections.js";
import { OAuth, OAuthError, metadata, type PendingRequest } from "./oauth.js";

/**
 * A "connector" lets an AI app you already have (ChatGPT, Claude, the Gemini app) read and change
 * things in Dodo and your Discord server. It speaks MCP, the standard plug for AI apps. It acts as
 * one person (the owner) and sees only what they can see in Discord, minus save-only channels.
 *
 * Sign-in is OAuth (src/oauth.ts), approved by the owner with a tap in their Discord DMs. The old
 * secret address (/mcp/<secret>) still works for setups made before sign-in existed.
 */

/** Who is calling: the owner's Discord id, and which app (for the activity log). */
export interface Caller {
  ownerId: string;
  via: string;
}

export interface ConnectorBackend {
  connectorSearch(c: Caller, query: string): Promise<string>;
  connectorRecent(c: Caller, collection: string | null, days: number): Promise<string>;
  connectorReminders(c: Caller): Promise<string>;
  connectorSave(c: Caller, title: string, content: string, channel: string | null): Promise<string>;
  connectorRemind(c: Caller, text: string, whenIso: string, repeat: string | null): Promise<string>;
  connectorAsk(c: Caller, question: string): Promise<string>;
  connectorRun(c: Caller, request: string): Promise<string>;
  connectorChange(c: Caller, request: string): Promise<string>;
  connectorCommands(c: Caller): Promise<string>;
  connectorStatus(c: Caller): Promise<string>;
  connectorChannels(c: Caller): Promise<string>;
  connectorRead(c: Caller, channel: string, limit: number): Promise<string>;
  connectorPost(c: Caller, channel: string, text: string): Promise<string>;
  connectorCreateChannel(c: Caller, name: string, category: string | null, topic: string | null, isPrivate: boolean): Promise<string>;
  connectorDm(c: Caller, text: string): Promise<string>;
  /** DM the owner "Allow <app>?" with Allow / Deny buttons for this sign-in. */
  connectorApproval(ownerId: string, req: PendingRequest): Promise<void>;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

export const TOOL_NAMES = [
  "add_reminder", "ask_dodo", "change_dodo", "create_channel", "dodo_commands", "dodo_status", "list_channels", "message_me",
  "post_message", "read_channel", "recent_saved", "run_dodo", "save_to_discord", "search_saved", "upcoming",
] as const;

export function buildMcpServer(backend: ConnectorBackend, caller: Caller): McpServer {
  const server = new McpServer(
    { name: "dodo", title: "Dodo", version: "2.0.0" },
    {
      instructions:
        "Dodo is the user's personal Discord bot: it files everything they post (quotes, videos, gift ideas, health notes, plans), " +
        "reminds them, runs daily check-ins, prints a daily paper and more. Use ask_dodo for any question about their life or saved things, " +
        "run_dodo to do anything Dodo can do (say it in plain words), dodo_commands to learn what Dodo can do and how features connect, " +
        "change_dodo to change Dodo's settings, and the channel tools to read or post in their Discord. Answers include links back to Discord; keep them.",
    },
  );
  type Def = { title: string; description: string; inputSchema: z.ZodRawShape; annotations: Record<string, boolean> };
  const register = server.registerTool.bind(server) as unknown as (name: string, def: Def, cb: (args: any) => Promise<ReturnType<typeof text>>) => void;
  const tool = (name: (typeof TOOL_NAMES)[number], def: Def, fn: (args: any) => Promise<string>) =>
    register(name, def, async (args) => text(await fn(args).catch((err) => `Dodo couldn't do that: ${err instanceof Error ? err.message : String(err)}`)));

  // ── Ask and find ──
  tool(
    "ask_dodo",
    {
      title: "Ask Dodo",
      description:
        "Ask Dodo anything about the user's saved things, plans, reminders, calendar, habits or past messages, in plain words, the way they'd ask in Discord. " +
        "Dodo works out what they mean and answers from everything it has, with links to the original messages. Prefer this over search_saved for questions.",
      inputSchema: { question: z.string().min(1).max(1000).describe("The question, in the user's own words") },
      annotations: READ,
    },
    ({ question }) => backend.connectorAsk(caller, question),
  );
  tool(
    "search_saved",
    {
      title: "Search my saved stuff",
      description: "Keyword search of everything saved in the Dodo Discord server (quotes, videos, gift ideas, skin and health notes, plans, projects). Returns matches with links.",
      inputSchema: { query: z.string().min(1).max(300).describe("Words to look for") },
      annotations: READ,
    },
    ({ query }) => backend.connectorSearch(caller, query),
  );
  tool(
    "recent_saved",
    {
      title: "What did I save lately?",
      description: "List recently saved items, optionally from one bucket.",
      inputSchema: {
        collection: z.enum(COLLECTIONS.map((c) => c.key) as [string, ...string[]]).optional().describe("Only this bucket"),
        days: z.number().int().min(1).max(365).optional().describe("How far back (default 7)"),
      },
      annotations: READ,
    },
    ({ collection, days }) => backend.connectorRecent(caller, collection ?? null, days ?? 7),
  );
  tool(
    "upcoming",
    { title: "What's coming up?", description: "Upcoming reminders and Google Calendar events.", inputSchema: {}, annotations: READ },
    () => backend.connectorReminders(caller),
  );

  // ── Dodo itself ──
  tool(
    "dodo_commands",
    {
      title: "What can Dodo do?",
      description:
        "Every Dodo command and feature: what it does, its options, and the plain words that run it. Read this before using run_dodo, " +
        "or when the user asks how Dodo's commands work or fit together.",
      inputSchema: {},
      annotations: READ,
    },
    () => backend.connectorCommands(caller),
  );
  tool(
    "run_dodo",
    {
      title: "Do something in Dodo",
      description:
        "Run any Dodo feature by saying it in plain words, exactly as the user would DM Dodo: 'print my paper', 'log weight 178.6 at 7am', " +
        "'turn on screen time', 'chart my weight', 'tidy up the server', 'send me my paper every morning'. Returns what Dodo replied. " +
        "Anything with buttons, charts or files is also sent to the user's Discord DMs. Nothing that deletes data runs this way.",
      inputSchema: { request: z.string().min(1).max(300).describe("What to do, in plain words") },
      annotations: WRITE,
    },
    ({ request }) => backend.connectorRun(caller, request),
  );
  tool(
    "change_dodo",
    {
      title: "Change how Dodo works",
      description:
        "Change Dodo's settings by saying it in plain words: 'send my paper at 7am instead', 'ask my weight at 8am', 'move my check-ins to the evening', " +
        "'turn off quote of the day'. Dodo works out which settings that means, checks them against its real commands, and applies them. " +
        "Only settings change (marked [setting] in dodo_commands); nothing is deleted. Returns what changed.",
      inputSchema: { request: z.string().min(1).max(500).describe("The change, in plain words") },
      annotations: WRITE,
    },
    ({ request }) => backend.connectorChange(caller, request),
  );
  tool(
    "dodo_status",
    {
      title: "Dodo's status",
      description: "Which version of Dodo is running, whether automatic updates work, AI requests left today, setup checklist, and which AI apps are connected.",
      inputSchema: {},
      annotations: READ,
    },
    () => backend.connectorStatus(caller),
  );

  // ── Discord ──
  tool(
    "list_channels",
    { title: "List my Discord channels", description: "The user's Discord channels by category, with what each holds.", inputSchema: {}, annotations: READ },
    () => backend.connectorChannels(caller),
  );
  tool(
    "read_channel",
    {
      title: "Read a Discord channel",
      description: "The latest messages in one channel, newest last, with links.",
      inputSchema: {
        channel: z.string().min(1).max(100).describe("Channel name (like 'inbox') or id"),
        limit: z.number().int().min(1).max(50).optional().describe("How many messages (default 20)"),
      },
      annotations: READ,
    },
    ({ channel, limit }) => backend.connectorRead(caller, channel, limit ?? 20),
  );
  tool(
    "save_to_discord",
    {
      title: "Save to my Discord",
      description:
        "Save something to the Dodo Discord server, where it gets sorted automatically. Use when the user says things like 'log this', 'save this conversation', " +
        "'add this to my notes'. Write a plain, jargon-free summary: key points and decisions, no filler.",
      inputSchema: {
        title: z.string().min(1).max(200).describe("Short plain title"),
        content: z.string().min(1).max(1800).describe("The summary or note to save"),
        channel: z.string().max(100).optional().describe("Channel name to post in (default: inbox)"),
      },
      annotations: WRITE,
    },
    ({ title, content, channel }) => backend.connectorSave(caller, title, content, channel ?? null),
  );
  tool(
    "post_message",
    {
      title: "Post in a Discord channel",
      description: "Post a message in one of the user's Discord channels, as Dodo. Other people who can see the channel will see it. It gets filed like any message.",
      inputSchema: {
        channel: z.string().min(1).max(100).describe("Channel name or id"),
        text: z.string().min(1).max(1900).describe("The message (Discord markdown works)"),
      },
      annotations: WRITE,
    },
    ({ channel, text: t }) => backend.connectorPost(caller, channel, t),
  );
  tool(
    "create_channel",
    {
      title: "Make a Discord channel",
      description: "Create a new text channel in the user's server. Needs the user to be allowed to manage channels. Never deletes or moves anything.",
      inputSchema: {
        name: z.string().min(1).max(90).describe("Channel name, like 'trip-ideas'"),
        category: z.string().max(100).optional().describe("Category to put it in, by name"),
        topic: z.string().max(1000).optional().describe("Channel description"),
        private: z.boolean().optional().describe("Only the user (and Dodo) can see it. Default false: it follows the category's visibility."),
      },
      annotations: WRITE,
    },
    ({ name, category, topic, private: p }) => backend.connectorCreateChannel(caller, name, category ?? null, topic ?? null, p ?? false),
  );
  tool(
    "message_me",
    {
      title: "Send me a Discord DM",
      description: "Send the user a direct message from Dodo in Discord, e.g. to hand off a list, a plan or a link to their phone.",
      inputSchema: { text: z.string().min(1).max(1900).describe("The message") },
      annotations: WRITE,
    },
    ({ text: t }) => backend.connectorDm(caller, t),
  );
  tool(
    "add_reminder",
    {
      title: "Remind me",
      description: "Set a reminder that pings the user in Discord.",
      inputSchema: {
        text: z.string().min(1).max(500).describe("What to remind about"),
        when: z.string().describe("ISO 8601 date-time with time zone offset"),
        repeat: z.enum(["daily", "weekdays", "weekly", "monthly"]).optional(),
      },
      annotations: WRITE,
    },
    ({ text: t, when, repeat }) => backend.connectorRemind(caller, t, when, repeat ?? null),
  );

  return server;
}

/** True if the request path carries the secret, e.g. /mcp/<secret>. Constant-time compare. */
export function authorized(url: string | undefined, secret: string): boolean {
  if (!secret) return false;
  const m = (url ?? "").split("?")[0]!.match(/^\/mcp\/([^/]+)\/?$/);
  if (!m) return false;
  const a = Buffer.from(m[1]!);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBody(req: IncomingMessage, max = 1_000_000): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new OAuthError("invalid_request", "Request too large", 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Allows `n` events per hour; a cheap guard against strangers who find the address. */
export class HourlyLimit {
  private times: number[] = [];
  constructor(private n: number, private now: () => number = Date.now) {}
  take(): boolean {
    const t = this.now();
    this.times = this.times.filter((x) => t - x < 3_600_000);
    if (this.times.length >= this.n) return false;
    this.times.push(t);
    return true;
  }
}

export interface ConnectorOptions {
  port: number;
  /** Legacy secret address; empty when only sign-in is used. */
  secret: string;
  ownerId: string;
  /** Public https address, like https://34-12-56-78.sslip.io. Sign-in needs it. */
  publicUrl: string | null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page the AI app opens for sign-in: shows the code and waits for the owner's tap in Discord. */
export function approvalPage(req: PendingRequest, nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect ${esc(req.client_name)} to Dodo</title>
<style>body{font:17px/1.5 system-ui,sans-serif;background:#1B2236;color:#fff;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:420px;padding:32px;text-align:center}h1{font-size:24px;margin:0 0 8px}.code{font:700 44px/1 ui-monospace,monospace;letter-spacing:8px;color:#FFD15C;margin:20px 0}
p{color:#c9cfdf}.s{color:#FF6F3C;font-weight:600}</style></head><body><main>
<div style="font-size:56px">🦤</div><h1>Connect ${esc(req.client_name)} to Dodo</h1>
<p>Dodo just sent you a Discord DM. Check it shows this code, then tap <b>Allow</b>.</p>
<div class="code">${esc(req.match)}</div><p id="s" class="s">Waiting for your tap…</p>
<p style="font-size:14px">Didn't get a DM? Make sure you can get DMs from server members, then try connecting again.</p>
</main><script nonce="${nonce}">
const id=${JSON.stringify(req.id)};const s=document.getElementById("s");
async function poll(){try{const r=await fetch("/authorize/wait?id="+encodeURIComponent(id));const j=await r.json();
if(j.redirect){s.textContent=j.status==="approved"?"Allowed. Taking you back…":"Not allowed.";location.href=j.redirect;return}
if(j.status==="expired"){s.textContent="This sign-in ran out. Try connecting again.";return}}catch{}setTimeout(poll,2000)}poll();
</script></body></html>`;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const isText = typeof body === "string";
  res.writeHead(status, { "content-type": isText ? "text/plain; charset=utf-8" : "application/json", "cache-control": "no-store", ...headers });
  res.end(isText ? body : JSON.stringify(body));
}

function basicAuth(req: IncomingMessage): { id: string; secret: string } | null {
  const h = req.headers.authorization ?? "";
  if (!h.startsWith("Basic ")) return null;
  const raw = Buffer.from(h.slice(6), "base64").toString("utf8");
  const at = raw.indexOf(":");
  if (at < 0) return null;
  return { id: decodeURIComponent(raw.slice(0, at)), secret: decodeURIComponent(raw.slice(at + 1)) };
}

async function serveMcp(backend: ConnectorBackend, caller: Caller, req: IncomingMessage, res: ServerResponse) {
  const raw = req.method === "POST" ? await readBody(req) : "";
  const body = raw ? JSON.parse(raw) : undefined;
  // Stateless: a fresh server per request keeps things simple and safe.
  const server = buildMcpServer(backend, caller);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

/** Every route the connector answers. Exported for tests; startConnector puts it on a port. */
export function connectorHandler(backend: ConnectorBackend, opts: ConnectorOptions, oauth: OAuth | null) {
  const base = opts.publicUrl?.replace(/\/+$/, "") ?? null;
  const meta = base ? metadata(base) : null;
  const registrations = new HourlyLimit(20);
  const approvals = new HourlyLimit(6);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/health") return send(res, 200, "ok");
      if (authorized(req.url, opts.secret)) return await serveMcp(backend, { ownerId: opts.ownerId, via: "secret link" }, req, res);
      if (!oauth || !meta || !base) return send(res, 404, "not found");

      if (path.startsWith("/.well-known/oauth-protected-resource")) return send(res, 200, meta.resource);
      if (path.startsWith("/.well-known/oauth-authorization-server")) return send(res, 200, meta.server);

      if (path === "/register" && req.method === "POST") {
        if (!registrations.take()) return send(res, 429, { error: "temporarily_unavailable" });
        return send(res, 201, oauth.register(JSON.parse((await readBody(req, 20_000)) || "{}")));
      }

      if (path === "/authorize" && req.method === "GET") {
        let pending: PendingRequest;
        try {
          if (!approvals.take()) throw new OAuthError("temporarily_unavailable", "Too many sign-ins this hour. Try again later.", 429);
          pending = await oauth.begin(url.searchParams);
        } catch (err) {
          const msg = err instanceof OAuthError ? err.message : "Something went wrong.";
          return send(res, err instanceof OAuthError ? err.status : 500, `Dodo couldn't start the sign-in: ${msg}`);
        }
        await backend.connectorApproval(opts.ownerId, pending);
        const nonce = randomBytes(16).toString("base64");
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
          "referrer-policy": "no-referrer",
          "x-content-type-options": "nosniff",
        });
        return void res.end(approvalPage(pending, nonce));
      }

      if (path === "/authorize/wait") {
        const r = oauth.request(url.searchParams.get("id") ?? "");
        if (!r) return send(res, 200, { status: "expired" });
        return send(res, 200, { status: r.status, redirect: r.status === "pending" ? undefined : r.redirect });
      }

      if (path === "/token" && req.method === "POST") {
        try {
          return send(res, 200, await oauth.exchange(new URLSearchParams(await readBody(req, 20_000)), basicAuth(req)));
        } catch (err) {
          if (err instanceof OAuthError) return send(res, err.status, { error: err.code, error_description: err.message });
          throw err;
        }
      }

      if (path === "/revoke" && req.method === "POST") {
        const form = new URLSearchParams(await readBody(req, 20_000));
        oauth.revokeToken(form.get("token") ?? "");
        return send(res, 200, {});
      }

      if (path === "/mcp" || path === "/") {
        const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1];
        const grant = bearer ? oauth.verify(bearer.trim()) : null;
        if (!grant) {
          return send(res, 401, { error: "invalid_token", error_description: "Sign in to Dodo first." }, {
            "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="dodo"`,
          });
        }
        return await serveMcp(backend, { ownerId: opts.ownerId, via: grant.client_name }, req, res);
      }
      return send(res, 404, "not found");
    } catch (err) {
      console.error("connector error:", err);
      if (!res.headersSent) send(res, err instanceof OAuthError ? err.status : 500, err instanceof OAuthError ? { error: err.code, error_description: err.message } : "error");
    }
  };
}

/** Start the connector on localhost. A web server in front (Caddy) adds HTTPS. */
export function startConnector(backend: ConnectorBackend, opts: ConnectorOptions, oauth: OAuth | null): Server {
  const http = createServer(connectorHandler(backend, opts, oauth));
  http.listen(opts.port, "127.0.0.1");
  // Expired sign-ins and tokens are cleared hourly.
  if (oauth) setInterval(() => oauth.sweep(), 3_600_000).unref();
  return http;
}
