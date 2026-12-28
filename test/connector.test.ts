import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TOOL_NAMES, buildMcpServer, connectorHandler, HourlyLimit, type Caller, type ConnectorBackend } from "../src/connector.js";
import { OAuth, OAuthError, appName, pkceMatches, validRedirect, type PendingRequest } from "../src/oauth.js";
import { payloadText } from "../src/capture.js";
import { Store } from "../src/db.js";

const verifier = "a".repeat(20) + "-._~" + "B".repeat(30);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const ISS = "https://1-2-3-4.sslip.io";

function fakeBackend(seen: unknown[] = [], approvals: PendingRequest[] = []): ConnectorBackend {
  const say = (name: string) => async (c: Caller, ...args: unknown[]) => (seen.push([name, c.via, ...args]), `${name} ok`);
  return {
    connectorSearch: say("search"), connectorRecent: say("recent"), connectorReminders: say("upcoming"), connectorSave: say("save"),
    connectorRemind: say("remind"), connectorAsk: say("ask"), connectorRun: say("run"), connectorChange: say("change"), connectorCommands: say("commands"),
    connectorStatus: say("status"), connectorChannels: say("channels"), connectorRead: say("read"), connectorPost: say("post"),
    connectorCreateChannel: say("create"), connectorDm: say("dm"),
    connectorApproval: async (_o, r) => void approvals.push(r),
  };
}

function authorizeQuery(clientId: string, redirect = "https://claude.ai/api/mcp/auth_callback") {
  return new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `${ISS}/mcp` });
}

test("oauth: helpers", () => {
  assert.equal(pkceMatches(verifier, challenge), true);
  assert.equal(pkceMatches(verifier + "x", challenge), false);
  assert.equal(pkceMatches("short", challenge), false);
  assert.equal(validRedirect("https://chatgpt.com/connector_platform_oauth_redirect"), true);
  assert.equal(validRedirect("http://localhost:6274/cb"), true);
  assert.equal(validRedirect("http://evil.com/cb"), false);
  assert.equal(validRedirect("https://x.com/cb#frag"), false);
  assert.equal(appName(undefined, "https://chatgpt.com/cb"), "ChatGPT");
  assert.equal(appName("", "https://claude.ai/api/mcp/auth_callback"), "Claude");
  assert.equal(appName("<b>Gemini</b>", "https://x.google.com/cb"), "bGeminib");
});

test("oauth: register, owner allows in Discord, tokens work, refresh rotates, disconnect ends access", async () => {
  let now = 1_000_000;
  const auth = new OAuth(new Store(":memory:"), () => now);
  const reg = auth.register({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], client_name: "Claude" }) as { client_id: string };
  const req = await auth.begin(authorizeQuery(reg.client_id));
  assert.match(req.match, /^\d{4}$/);
  assert.equal(req.client_name, "Claude");
  assert.equal(auth.request(req.id)!.status, "pending");

  const done = auth.decide(req.id, true, ISS)!;
  assert.equal(done.status, "approved");
  const back = new URL(done.redirect!);
  assert.equal(back.origin + back.pathname, "https://claude.ai/api/mcp/auth_callback");
  assert.equal(back.searchParams.get("state"), "xyz");
  assert.equal(back.searchParams.get("iss"), ISS);
  const code = back.searchParams.get("code")!;

  const form = (o: Record<string, string>) => new URLSearchParams({ client_id: reg.client_id, ...o });
  // A wrong verifier fails, and burns the code.
  await assert.rejects(auth.exchange(form({ grant_type: "authorization_code", code, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_verifier: verifier + "x" }), null), OAuthError);
  await assert.rejects(auth.exchange(form({ grant_type: "authorization_code", code, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_verifier: verifier }), null), /expired or was already used/);

  // Fresh sign-in, right verifier.
  const req2 = await auth.begin(authorizeQuery(reg.client_id));
  const code2 = new URL(auth.decide(req2.id, true, ISS)!.redirect!).searchParams.get("code")!;
  const t = await auth.exchange(form({ grant_type: "authorization_code", code: code2, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_verifier: verifier }), null);
  assert.equal(t.token_type, "Bearer");
  assert.equal(auth.verify(t.access_token)!.client_name, "Claude");
  assert.equal(auth.verify("nope"), null);

  const t2 = await auth.exchange(form({ grant_type: "refresh_token", refresh_token: t.refresh_token }), null);
  assert.ok(auth.verify(t2.access_token));
  await assert.rejects(auth.exchange(form({ grant_type: "refresh_token", refresh_token: t.refresh_token }), null), /connect Dodo again/);

  now += 61 * 60_000; // access tokens last an hour
  assert.equal(auth.verify(t2.access_token), null);
  const t3 = await auth.exchange(form({ grant_type: "refresh_token", refresh_token: t2.refresh_token }), null);
  assert.ok(auth.verify(t3.access_token));

  assert.equal(auth.grants().length, 2);
  const g = auth.verify(t3.access_token)!;
  auth.disconnect(g.id);
  assert.equal(auth.verify(t3.access_token), null);
  await assert.rejects(auth.exchange(form({ grant_type: "refresh_token", refresh_token: t3.refresh_token }), null));
});

test("oauth: deny, bad redirect, no PKCE, confidential clients, too many waiting, expiry", async () => {
  let now = 5_000_000;
  const auth = new OAuth(new Store(":memory:"), () => now);
  const reg = auth.register({ redirect_uris: ["https://chatgpt.com/cb"], token_endpoint_auth_method: "client_secret_post" }) as { client_id: string; client_secret: string };
  assert.ok(reg.client_secret);
  assert.throws(() => auth.register({ redirect_uris: ["http://evil.com/cb"] }), /https/);
  await assert.rejects(auth.begin(authorizeQuery(reg.client_id, "https://evil.com/cb")), /return address/);
  const noPkce = authorizeQuery(reg.client_id, "https://chatgpt.com/cb");
  noPkce.delete("code_challenge");
  await assert.rejects(auth.begin(noPkce), /PKCE/);
  await assert.rejects(auth.begin(authorizeQuery("dodo_unknown", "https://chatgpt.com/cb")), /isn't registered/);

  const r = await auth.begin(authorizeQuery(reg.client_id, "https://chatgpt.com/cb"));
  const denied = auth.decide(r.id, false, ISS)!;
  assert.equal(new URL(denied.redirect!).searchParams.get("error"), "access_denied");
  assert.equal(auth.grants().length, 0);

  const r2 = await auth.begin(authorizeQuery(reg.client_id, "https://chatgpt.com/cb"));
  const code = new URL(auth.decide(r2.id, true, ISS)!.redirect!).searchParams.get("code")!;
  const base = { grant_type: "authorization_code", code, redirect_uri: "https://chatgpt.com/cb", code_verifier: verifier, client_id: reg.client_id };
  await assert.rejects(auth.exchange(new URLSearchParams({ ...base, client_secret: "wrong" }), null), /secret/);
  const ok = await auth.exchange(new URLSearchParams(base), { id: reg.client_id, secret: reg.client_secret }).catch((e) => e);
  // The wrong-secret try was rejected before the code was touched, so the code still works.
  assert.equal(ok.token_type, "Bearer");

  for (let k = 0; k < 3; k++) await auth.begin(authorizeQuery(reg.client_id, "https://chatgpt.com/cb"));
  await assert.rejects(auth.begin(authorizeQuery(reg.client_id, "https://chatgpt.com/cb")), /Too many/);
  now += 11 * 60_000;
  const fresh = await auth.begin(authorizeQuery(reg.client_id, "https://chatgpt.com/cb"));
  assert.ok(fresh);
  now += 11 * 60_000;
  assert.equal(auth.request(fresh.id), null);
  assert.equal(auth.decide(fresh.id, true, ISS), null);
});

test("oauth: published client identity (CIMD) only from known AI-app hosts", async () => {
  const fetched: string[] = [];
  const auth = new OAuth(new Store(":memory:"), Date.now, async (url) => {
    fetched.push(url);
    return { client_id: url, client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] };
  });
  const id = "https://claude.ai/oauth/claude-code-client-metadata";
  const r = await auth.begin(authorizeQuery(id));
  assert.equal(r.client_name, "Claude");
  await assert.rejects(auth.begin(authorizeQuery("https://attacker.example/meta.json")), /isn't registered/);
  await assert.rejects(auth.begin(authorizeQuery("https://claude.ai:8443/meta")), /isn't registered/);
  assert.deepEqual(fetched, [id]);
});

test("connector: every tool is listed and acts as the owner, through the app that called", async () => {
  const seen: unknown[] = [];
  const server = buildMcpServer(fakeBackend(seen), { ownerId: "owner-1", via: "ChatGPT" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
  // Reads say they're read-only, so apps don't ask before each one.
  assert.equal(tools.find((t) => t.name === "ask_dodo")!.annotations?.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === "post_message")!.annotations?.readOnlyHint, false);
  const res = await client.callTool({ name: "ask_dodo", arguments: { question: "gift ideas for mom?" } });
  assert.deepEqual(res.content, [{ type: "text", text: "ask ok" }]);
  await client.callTool({ name: "run_dodo", arguments: { request: "print my paper" } });
  await client.callTool({ name: "create_channel", arguments: { name: "trip-ideas", private: true } });
  await client.callTool({ name: "change_dodo", arguments: { request: "send my paper at 7am" } });
  assert.deepEqual(seen, [["ask", "ChatGPT", "gift ideas for mom?"], ["run", "ChatGPT", "print my paper"], ["create", "ChatGPT", "trip-ideas", null, null, true], ["change", "ChatGPT", "send my paper at 7am"]]);
  await client.close();
});

test("connector: a backend error comes back as words, not a crash", async () => {
  const backend = { ...fakeBackend(), connectorRun: async () => { throw new Error("The connector owner isn't in any server with the bot."); } };
  const server = buildMcpServer(backend, { ownerId: "o", via: "Claude" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(b);
  const res = await client.callTool({ name: "run_dodo", arguments: { request: "x" } });
  assert.match((res.content as { text: string }[])[0]!.text, /couldn't do that: The connector owner/);
  await client.close();
});

async function listen(handler: ReturnType<typeof connectorHandler>): Promise<{ url: string; server: Server }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

test("connector over HTTP: discovery, sign-in page, approval, then MCP with the token", async () => {
  const approvals: PendingRequest[] = [];
  const seen: unknown[] = [];
  const auth = new OAuth(new Store(":memory:"));
  const { url, server } = await listen(connectorHandler(fakeBackend(seen, approvals), { port: 0, secret: "", ownerId: "owner-1", publicUrl: ISS }, auth));
  try {
    // No token: 401 that points at the sign-in.
    const r401 = await fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(r401.status, 401);
    assert.match(r401.headers.get("www-authenticate")!, /resource_metadata="https:\/\/1-2-3-4\.sslip\.io\/\.well-known\/oauth-protected-resource"/);

    const pr = await (await fetch(`${url}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(pr.resource, `${ISS}/mcp`);
    const as = await (await fetch(`${url}/.well-known/oauth-authorization-server`)).json();
    assert.equal(as.token_endpoint, `${ISS}/token`);
    assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);

    const reg = await (await fetch(`${url}/register`, { method: "POST", body: JSON.stringify({ redirect_uris: ["https://gemini.google.com/cb"], client_name: "Gemini" }) })).json();
    const page = await fetch(`${url}/authorize?${authorizeQuery(reg.client_id, "https://gemini.google.com/cb")}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy")!, /script-src 'nonce-/);
    const html = await page.text();
    assert.equal(approvals.length, 1, "the owner got a DM");
    assert.ok(html.includes(approvals[0]!.match), "the page shows the same code as the DM");

    const waiting = await (await fetch(`${url}/authorize/wait?id=${approvals[0]!.id}`)).json();
    assert.deepEqual(waiting, { status: "pending" });
    auth.decide(approvals[0]!.id, true, ISS); // the owner taps Allow
    const ready = await (await fetch(`${url}/authorize/wait?id=${approvals[0]!.id}`)).json();
    const code = new URL(ready.redirect).searchParams.get("code")!;

    const tok = await (
      await fetch(`${url}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: "https://gemini.google.com/cb", code_verifier: verifier, client_id: reg.client_id }),
      })
    ).json();
    assert.ok(tok.access_token);

    const bad = await fetch(`${url}/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: reg.client_id }) });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "invalid_grant");

    const mcp = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_saved", arguments: { query: "retinol" } } }),
    });
    assert.equal(mcp.status, 200);
    const body = await mcp.json();
    assert.equal(body.result.content[0].text, "search ok");
    assert.deepEqual(seen, [["search", "Gemini", "retinol"]]);
  } finally {
    server.close();
  }
});

test("connector over HTTP: the old secret address still works; without a public address there's no sign-in", async () => {
  const seen: unknown[] = [];
  const { url, server } = await listen(connectorHandler(fakeBackend(seen), { port: 0, secret: "s3cret", ownerId: "o", publicUrl: null }, null));
  try {
    assert.equal((await fetch(`${url}/.well-known/oauth-authorization-server`)).status, 404);
    assert.equal((await fetch(`${url}/mcp`, { method: "POST", body: "{}" })).status, 404);
    const res = await fetch(`${url}/mcp/s3cret`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upcoming", arguments: {} } }),
    });
    assert.equal((await res.json()).result.content[0].text, "upcoming ok");
    assert.deepEqual(seen, [["upcoming", "secret link"]]);
  } finally {
    server.close();
  }
});

test("connector: hourly limit", () => {
  let now = 0;
  const l = new HourlyLimit(2, () => now);
  assert.equal(l.take(), true);
  assert.equal(l.take(), true);
  assert.equal(l.take(), false);
  now = 3_600_001;
  assert.equal(l.take(), true);
});

test("capture: replies become plain text for the AI app", () => {
  assert.equal(payloadText("hi"), "hi");
  const t = payloadText({
    content: "📊 Your week",
    embeds: [{ title: "Weight", description: "178.6 → 177.9", fields: [{ name: "Days", value: "5/7" }] }],
    files: [{ name: "trends.png" }],
    components: [{ components: [{ label: "Log now" }, { label: "Chart" }] }],
  });
  assert.equal(t, "📊 Your week\n**Weight**\n178.6 → 177.9\nDays: 5/7\n(attached: trends.png)\n(buttons: Log now · Chart)");
});
