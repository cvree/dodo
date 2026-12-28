// Sign-in for the connector, so ChatGPT, Claude and the Gemini app can reach Dodo without a
// secret link that works for anyone who sees it. It's standard OAuth 2.1 (what all three apps
// speak), with one twist: there's no password. When an app asks to connect, Dodo DMs the owner
// "Allow ChatGPT?" with a short code that the sign-in page also shows, and only the owner's tap
// lets it in. Tokens are stored as hashes; disconnecting an app (in /status) ends its access.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** The slice of the database this needs: Dodo's key/value state table. */
export interface OAuthKV {
  getState(key: string): string | null;
  setState(key: string, value: string): void;
  statesLike(prefix: string): { key: string; value: string }[];
  deleteState(key: string): void;
}

export interface OAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  /** Hash of the secret, for apps that registered as confidential clients. */
  secret_hash?: string;
  created_at: number;
}

/** One app the owner allowed in. Every token belongs to one; deleting it disconnects the app. */
export interface Grant {
  id: string;
  client_id: string;
  client_name: string;
  created_at: number;
  last_used: number;
}

export interface PendingRequest {
  id: string;
  client_id: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  resource: string | null;
  /** The code shown both on the sign-in page and in the owner's DM, so they know it's the same request. */
  match: string;
  created_at: number;
  status: "pending" | "approved" | "denied";
  /** Set once approved: where the sign-in page sends the browser next. */
  redirect?: string;
}

export interface TokenSet {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

const MIN = 60_000;
const ACCESS_TTL = 60 * MIN;
const REFRESH_TTL = 60 * 24 * 60 * MIN; // 60 days
const CODE_TTL = 5 * MIN;
const REQUEST_TTL = 10 * MIN;
const MAX_PENDING = 3;
const MAX_CLIENTS = 40;
export const SCOPE = "dodo";

const P = {
  client: "oauth:client:",
  grant: "oauth:grant:",
  req: "oauth:req:",
  code: "oauth:code:",
  access: "oauth:at:",
  refresh: "oauth:rt:",
};

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (buf: Buffer) => buf.toString("base64url");
const token = (bytes = 32) => b64url(randomBytes(bytes));

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge sent at the start. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEqual(b64url(createHash("sha256").update(verifier).digest()), challenge);
}

/** Redirects must be https, or http on this computer (for desktop apps). No fragments. */
export function validRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** A friendly name for an app, from what it calls itself or where it sends you back. */
export function appName(clientName: string | undefined, redirectUri: string): string {
  const named = (clientName ?? "").replace(/[^\p{L}\p{N} .\-_()]/gu, "").trim().slice(0, 40);
  if (named) return named;
  let host = "";
  try {
    host = new URL(redirectUri).hostname;
  } catch {}
  if (/(^|\.)(claude\.ai|anthropic\.com)$/.test(host)) return "Claude";
  if (/(^|\.)(chatgpt\.com|openai\.com)$/.test(host)) return "ChatGPT";
  if (/(^|\.)google\.com$/.test(host)) return "Gemini";
  return host || "An AI app";
}

/**
 * Hosts whose Client ID Metadata Documents Dodo will fetch (the "published identity" Claude and
 * ChatGPT can use instead of registering). Anything else registers the normal way, so the server
 * never fetches arbitrary addresses.
 */
export const METADATA_HOSTS = /(^|\.)(claude\.ai|anthropic\.com|claude\.com|chatgpt\.com|openai\.com|google\.com|googleusercontent\.com)$/;

export class OAuth {
  constructor(
    private kv: OAuthKV,
    private now: () => number = Date.now,
    private fetchJson: (url: string) => Promise<unknown> = defaultFetchJson,
  ) {}

  private get<T>(key: string): T | null {
    const raw = this.kv.getState(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  private put(key: string, v: unknown) {
    this.kv.setState(key, JSON.stringify(v));
  }

  // ───────── clients ─────────

  /** Dynamic Client Registration (RFC 7591): what Gemini and most apps do first. */
  register(body: Record<string, unknown>): Record<string, unknown> {
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === "string") : [];
    if (!uris.length || uris.length > 10 || !uris.every(validRedirect)) throw new OAuthError("invalid_redirect_uri", "Redirect addresses must be https.");
    const method = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
    if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) throw new OAuthError("invalid_client_metadata", "Unsupported token_endpoint_auth_method.");
    this.pruneClients();
    const client: OAuthClient = {
      client_id: `dodo_${token(18)}`,
      client_name: appName(typeof body.client_name === "string" ? body.client_name : undefined, uris[0]!),
      redirect_uris: uris,
      created_at: this.now(),
    };
    let secret: string | undefined;
    if (method !== "none") {
      secret = token(32);
      client.secret_hash = sha256(secret);
    }
    this.put(P.client + client.client_id, client);
    return {
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uris: uris,
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(client.created_at / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    };
  }

  /** Keep only the newest registrations, and never drop one an allowed app still uses. */
  private pruneClients() {
    const inUse = new Set(this.grants().map((g) => g.client_id));
    const all = this.kv
      .statesLike(P.client)
      .map((r) => JSON.parse(r.value) as OAuthClient)
      .filter((c) => !inUse.has(c.client_id))
      .sort((a, b) => b.created_at - a.created_at);
    for (const c of all.slice(MAX_CLIENTS - 1)) this.kv.deleteState(P.client + c.client_id);
  }

  /** A registered client, or one identified by its metadata document URL (CIMD). */
  async client(clientId: string): Promise<OAuthClient | null> {
    const saved = this.get<OAuthClient>(P.client + clientId);
    if (saved) return saved;
    if (!/^https:\/\//.test(clientId)) return null;
    let url: URL;
    try {
      url = new URL(clientId);
    } catch {
      return null;
    }
    if (!METADATA_HOSTS.test(url.hostname) || url.port) return null;
    const doc = (await this.fetchJson(clientId).catch(() => null)) as Record<string, unknown> | null;
    if (!doc || doc.client_id !== clientId) return null;
    const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === "string" && validRedirect(u)) : [];
    if (!uris.length) return null;
    // Not saved: the document is the source of truth and is read again next time.
    return { client_id: clientId, client_name: appName(typeof doc.client_name === "string" ? doc.client_name : undefined, uris[0]!), redirect_uris: uris, created_at: this.now() };
  }

  // ───────── sign-in ─────────

  /** Start a sign-in. The caller DMs the owner; the page waits for their tap. */
  async begin(q: URLSearchParams): Promise<PendingRequest> {
    const clientId = q.get("client_id") ?? "";
    const redirect = q.get("redirect_uri") ?? "";
    const client = await this.client(clientId);
    if (!client) throw new OAuthError("invalid_client", "This app isn't registered with Dodo. Remove it in the AI app and add Dodo again.");
    if (!client.redirect_uris.includes(redirect)) throw new OAuthError("invalid_request", "That return address doesn't match the app's registration.");
    if (q.get("response_type") !== "code") throw new OAuthError("unsupported_response_type", "Only the code flow is supported.");
    const challenge = q.get("code_challenge") ?? "";
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9\-_]{43}$/.test(challenge)) throw new OAuthError("invalid_request", "PKCE with S256 is required.");
    this.sweep();
    const pending = this.kv.statesLike(P.req).map((r) => JSON.parse(r.value) as PendingRequest).filter((r) => r.status === "pending");
    if (pending.length >= MAX_PENDING) throw new OAuthError("temporarily_unavailable", "Too many sign-ins waiting. Answer the ones in your Discord DMs or wait 10 minutes.", 429);
    const req: PendingRequest = {
      id: token(18),
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uri: redirect,
      code_challenge: challenge,
      state: q.get("state"),
      resource: q.get("resource"),
      match: String(randomInt(0, 10_000)).padStart(4, "0"),
      created_at: this.now(),
      status: "pending",
    };
    this.put(P.req + req.id, req);
    return req;
  }

  request(id: string): PendingRequest | null {
    const r = this.get<PendingRequest>(P.req + id);
    if (!r || this.now() - r.created_at > REQUEST_TTL) return null;
    return r;
  }

  /** The owner tapped Allow or Deny in Discord. Returns the request, or null if it ran out. */
  decide(id: string, allow: boolean, issuer: string): PendingRequest | null {
    const r = this.request(id);
    if (!r || r.status !== "pending") return r;
    const back = new URL(r.redirect_uri);
    if (allow) {
      const code = token(32);
      const grant: Grant = { id: token(12), client_id: r.client_id, client_name: r.client_name, created_at: this.now(), last_used: this.now() };
      this.put(P.grant + grant.id, grant);
      this.put(P.code + sha256(code), { grant: grant.id, client_id: r.client_id, redirect_uri: r.redirect_uri, challenge: r.code_challenge, exp: this.now() + CODE_TTL });
      back.searchParams.set("code", code);
      r.status = "approved";
    } else {
      back.searchParams.set("error", "access_denied");
      r.status = "denied";
    }
    if (r.state !== null) back.searchParams.set("state", r.state);
    back.searchParams.set("iss", issuer);
    r.redirect = back.toString();
    this.put(P.req + r.id, r);
    return r;
  }

  // ───────── tokens ─────────

  private async checkClient(form: URLSearchParams, basic: { id: string; secret: string } | null): Promise<OAuthClient> {
    const id = basic?.id ?? form.get("client_id") ?? "";
    const client = await this.client(id);
    if (!client) throw new OAuthError("invalid_client", "Unknown app.", 401);
    if (client.secret_hash) {
      const secret = basic?.secret ?? form.get("client_secret") ?? "";
      if (!safeEqual(sha256(secret), client.secret_hash)) throw new OAuthError("invalid_client", "Wrong app secret.", 401);
    }
    return client;
  }

  async exchange(form: URLSearchParams, basic: { id: string; secret: string } | null): Promise<TokenSet> {
    const client = await this.checkClient(form, basic);
    const type = form.get("grant_type");
    if (type === "authorization_code") {
      const key = P.code + sha256(form.get("code") ?? "");
      const c = this.get<{ grant: string; client_id: string; redirect_uri: string; challenge: string; exp: number }>(key);
      this.kv.deleteState(key); // single use, whatever happens next
      if (!c || c.exp < this.now() || c.client_id !== client.client_id) throw new OAuthError("invalid_grant", "That sign-in code expired or was already used.");
      if (form.get("redirect_uri") !== c.redirect_uri) throw new OAuthError("invalid_grant", "Return address changed.");
      if (!pkceMatches(form.get("code_verifier") ?? "", c.challenge)) throw new OAuthError("invalid_grant", "PKCE check failed.");
      if (!this.grant(c.grant)) throw new OAuthError("invalid_grant", "This app was disconnected.");
      return this.issue(c.grant);
    }
    if (type === "refresh_token") {
      const key = P.refresh + sha256(form.get("refresh_token") ?? "");
      const r = this.get<{ grant: string; client_id: string; exp: number }>(key);
      this.kv.deleteState(key); // rotate: each refresh token works once
      if (!r || r.exp < this.now() || r.client_id !== client.client_id || !this.grant(r.grant)) throw new OAuthError("invalid_grant", "Please connect Dodo again.");
      return this.issue(r.grant);
    }
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }

  private issue(grantId: string): TokenSet {
    const grant = this.grant(grantId)!;
    const access = token(32);
    const refresh = token(32);
    this.put(P.access + sha256(access), { grant: grantId, exp: this.now() + ACCESS_TTL });
    this.put(P.refresh + sha256(refresh), { grant: grantId, client_id: grant.client_id, exp: this.now() + REFRESH_TTL });
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: SCOPE };
  }

  /** The app behind a bearer token, or null. Marks it used (at most once a minute). */
  verify(accessToken: string): Grant | null {
    const t = this.get<{ grant: string; exp: number }>(P.access + sha256(accessToken));
    if (!t || t.exp < this.now()) return null;
    const g = this.grant(t.grant);
    if (g && this.now() - g.last_used > MIN) this.put(P.grant + g.id, { ...g, last_used: this.now() });
    return g;
  }

  revokeToken(value: string): void {
    this.kv.deleteState(P.access + sha256(value));
    this.kv.deleteState(P.refresh + sha256(value));
  }

  // ───────── connected apps ─────────

  grant(id: string): Grant | null {
    return this.get<Grant>(P.grant + id);
  }

  grants(): Grant[] {
    return this.kv
      .statesLike(P.grant)
      .map((r) => JSON.parse(r.value) as Grant)
      .sort((a, b) => b.last_used - a.last_used);
  }

  /** Disconnect an app: its tokens stop working at once (they're checked against the grant). */
  disconnect(grantId: string): Grant | null {
    const g = this.grant(grantId);
    this.kv.deleteState(P.grant + grantId);
    for (const prefix of [P.access, P.refresh]) {
      for (const row of this.kv.statesLike(prefix)) if ((JSON.parse(row.value) as { grant: string }).grant === grantId) this.kv.deleteState(row.key);
    }
    return g;
  }

  /** Forget expired sign-ins, codes and tokens. */
  sweep(): void {
    const now = this.now();
    for (const r of this.kv.statesLike(P.req)) if (now - (JSON.parse(r.value) as PendingRequest).created_at > REQUEST_TTL) this.kv.deleteState(r.key);
    for (const prefix of [P.code, P.access, P.refresh]) {
      for (const r of this.kv.statesLike(prefix)) if ((JSON.parse(r.value) as { exp: number }).exp < now) this.kv.deleteState(r.key);
    }
  }
}

async function defaultFetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`metadata ${res.status}`);
  const text = await res.text();
  if (text.length > 64_000) throw new Error("metadata too large");
  return JSON.parse(text);
}

/** The discovery documents apps read to find the sign-in. */
export function metadata(base: string) {
  return {
    resource: {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: "Dodo",
    },
    server: {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      revocation_endpoint: `${base}/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: [SCOPE],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    },
  };
}
