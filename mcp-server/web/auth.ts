/**
 * Optional authentication for the HTTP entry point: /mcp and the task API.
 *
 * MCP_AUTH_MODE = off (default) | log | enforce. With "off" no AuthGate is created at all, so every
 * request takes exactly the path it takes without this file.
 *
 * - log: what "enforce" would refuse is allowed and logged. One exception: a Bearer header with an
 *   empty value is refused, because it is a broken caller (a token reference that resolved to
 *   nothing), not a caller without a token.
 * - enforce: refused with 401 (credential), 403 (origin) or 400 (token in the query string).
 *
 * The server stores only SHA-256 hashes. No header value, cookie, body or query string is logged.
 */

import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
  type KeyObject,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type AuthMode = 'off' | 'log' | 'enforce';
export type Scope = 'mcp' | 'tasks' | 'browser';
type Reason = 'none' | 'bad' | 'origin' | 'query';

export const SESSION_COOKIE = '__Host-tasks';
const DAY = 24 * 3600e3;
const SESSION_ABSOLUTE = 30 * DAY;
const SESSION_IDLE = 14 * DAY;
const MIN_KEY_LENGTH = 43;
const LOGIN_FAILURES_PER_MINUTE = 20;
const MINUTE = 60e3;

interface TokenEntry {
  label: string;
  /** label, or label#n when the file holds more than one line with that label. */
  name: string;
  scopes: Scope[];
  hash: Buffer;
}

export function parseTokens(text: string): TokenEntry[] {
  const entries: TokenEntry[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const bad = (why: string) => new Error(`line ${i + 1}: ${why}`);
    const parts = line.split(/\s+/);
    if (parts.length !== 3) throw bad('expected "label scope sha256hex"');
    const [label, scopeList, hex] = parts;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(label)) throw bad('invalid label');
    const scopes = scopeList.split(',') as Scope[];
    if (scopes.some((s) => s !== 'mcp' && s !== 'tasks' && s !== 'browser')) {
      throw bad('scope must be mcp, tasks, mcp,tasks or browser');
    }
    if (scopes.includes('browser') && scopes.length > 1) {
      throw bad('"browser" cannot be combined with another scope');
    }
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw bad('hash must be 64 hex characters');
    entries.push({ label, name: label, scopes, hash: Buffer.from(hex, 'hex') });
  });
  const seen = new Map<string, number>();
  for (const e of entries) seen.set(e.label, (seen.get(e.label) ?? 0) + 1);
  const index = new Map<string, number>();
  for (const e of entries) {
    if (seen.get(e.label)! < 2) continue;
    const n = (index.get(e.label) ?? 0) + 1;
    index.set(e.label, n);
    e.name = `${e.label}#${n}`;
  }
  return entries;
}

const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** The token file, re-read on every use so that a change needs no restart. */
class TokenStore {
  private text: string | undefined;
  private entries: TokenEntry[] = [];
  private problem = '';
  loaded = false;

  constructor(
    private path: string | undefined,
    private warn: (msg: string) => void
  ) {}

  current(): TokenEntry[] {
    if (!this.path) return this.entries;
    try {
      const text = readFileSync(this.path, 'utf8');
      if (text !== this.text) {
        this.entries = parseTokens(text);
        this.text = text;
        this.loaded = true;
      }
      this.problem = '';
    } catch (e) {
      // 保留上一次成功读取的内容：写到一半的文件不应让所有调用方掉线
      const code = (e as NodeJS.ErrnoException).code;
      const problem = code ? `cannot be read (${code})` : (e as Error).message;
      if (problem !== this.problem) {
        this.problem = problem;
        this.warn(`auth: token file ${problem}; keeping the last good set`);
      }
    }
    return this.entries;
  }

  /** Every entry whose hash matches. Compares against all entries, with no early exit. */
  match(value: string): TokenEntry[] {
    const hash = sha256(value);
    return this.current().filter((e) => timingSafeEqual(e.hash, hash));
  }
}

interface AssertionConfig {
  header: string;
  issuer: string;
  audience: string;
  jwksUrl: string;
}

/** Checks a signed identity-proxy assertion (a JWT, RS256 only). */
class AssertionVerifier {
  private keys = new Map<string, KeyObject>();
  private lastFetch = 0;
  private fetching: Promise<void> | undefined;

  constructor(
    readonly config: AssertionConfig,
    private warn: (msg: string) => void
  ) {}

  private refresh(): Promise<void> {
    if (this.fetching) return this.fetching;
    if (Date.now() - this.lastFetch < MINUTE) return Promise.resolve();
    this.lastFetch = Date.now();
    this.fetching = (async () => {
      try {
        const res = await fetch(this.config.jwksUrl, {
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { keys?: any[] };
        const keys = new Map<string, KeyObject>();
        for (const jwk of body.keys ?? []) {
          if (jwk?.kty === 'RSA' && typeof jwk.kid === 'string') {
            keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
          }
        }
        this.keys = keys;
      } catch (e) {
        this.warn(`auth: could not fetch the assertion keys: ${(e as Error).message}`);
      } finally {
        this.fetching = undefined;
      }
    })();
    return this.fetching;
  }

  /** The subject of a valid assertion, or undefined. */
  async verify(token: string): Promise<string | undefined> {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return undefined;
      const decode = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
      const header = decode(parts[0]);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') return undefined;
      if (!this.keys.has(header.kid)) await this.refresh();
      const key = this.keys.get(header.kid);
      if (!key) return undefined;
      const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
      if (!verifySignature('RSA-SHA256', signed, key, Buffer.from(parts[2], 'base64url'))) {
        return undefined;
      }
      const claims = decode(parts[1]);
      const now = Date.now() / 1000;
      if (claims.iss !== this.config.issuer) return undefined;
      if (![claims.aud].flat().includes(this.config.audience)) return undefined;
      if (typeof claims.exp !== 'number' || claims.exp <= now) return undefined;
      if (typeof claims.nbf === 'number' && claims.nbf > now + 60) return undefined;
      return String(claims.sub ?? claims.email ?? '');
    } catch {
      return undefined;
    }
  }
}

interface Session {
  keyHash: Buffer;
  created: number;
  lastSeen: number;
}

interface Credential {
  /** Set when the credential is valid: who the caller is. */
  identity?: string;
  /** Name for the log, when known. */
  label?: string;
  viaCookie?: boolean;
  problem?: 'none' | 'bad';
  emptyBearer?: boolean;
}

export interface Route {
  /** A fixed name for the log, never the raw path. */
  name: string;
  scope: 'mcp' | 'tasks';
  /** A write on the task API: a cookie-authenticated one must also carry a matching Origin. */
  write?: boolean;
}

export type Decision = { allowed: false } | { allowed: true; identity?: string };

/** True when the Origin header names the host the request was addressed to. */
export function originMatchesHost(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    // 反向代理可能改写 Host，所以也接受 X-Forwarded-Host
    return [req.headers.host, req.headers['x-forwarded-host']].flat().includes(host);
  } catch {
    return false;
  }
}

function hasQueryToken(req: IncomingMessage): boolean {
  const query = (req.url ?? '').split('?').slice(1).join('?');
  const params = new URLSearchParams(query);
  return params.has('token') || params.has('access_token');
}

function sessionCookie(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === SESSION_COOKIE) return part.slice(eq + 1).trim();
  }
  return undefined;
}

function clientClass(userAgent: string | undefined): string {
  const ua = (userAgent ?? '').toLowerCase();
  if (ua.startsWith('mozilla/')) return 'browser';
  if (ua.startsWith('curl/')) return 'curl';
  if (ua.startsWith('node') || ua.startsWith('undici')) return 'node';
  if (ua.startsWith('python')) return 'python';
  return 'other';
}

/** One line per distinct event, then at most one a minute with a count of the repeats. */
class AuthLog {
  private seen = new Map<string, { at: number; repeats: number }>();

  constructor(private write: (msg: string) => void) {
    setInterval(() => this.flush(), MINUTE).unref();
  }

  line(key: string): void {
    const now = Date.now();
    const entry = this.seen.get(key);
    if (entry && now - entry.at < MINUTE) {
      entry.repeats++;
      return;
    }
    this.emit(key, now, entry?.repeats ?? 0);
    this.seen.set(key, { at: now, repeats: 0 });
  }

  private emit(key: string, now: number, repeats: number): void {
    const count = repeats ? ` repeats=${repeats}` : '';
    this.write(`auth: time=${new Date(now).toISOString()} ${key}${count}`);
  }

  private flush(): void {
    const now = Date.now();
    for (const [key, entry] of this.seen) {
      if (now - entry.at < MINUTE) continue;
      if (entry.repeats) this.emit(key, now, entry.repeats);
      this.seen.delete(key);
    }
  }
}

export interface AuthOptions {
  mode: 'log' | 'enforce';
  tokensFile?: string;
  allowedOrigins: string[];
  assertion?: AssertionConfig;
}

export class AuthGate {
  readonly mode: 'log' | 'enforce';
  private tokens: TokenStore;
  private allowedOrigins: Set<string>;
  private assertion: AssertionVerifier | undefined;
  private sessions = new Map<string, Session>();
  private failures: number[] = [];
  private log: AuthLog;

  constructor(options: AuthOptions, write: (msg: string) => void) {
    this.mode = options.mode;
    this.tokens = new TokenStore(options.tokensFile, write);
    this.allowedOrigins = new Set(options.allowedOrigins);
    this.assertion = options.assertion
      ? new AssertionVerifier(options.assertion, write)
      : undefined;
    this.log = new AuthLog(write);
    this.tokens.current();
    if (this.mode === 'enforce' && !this.assertion && !this.tokens.loaded) {
      throw new Error(
        'MCP_AUTH_MODE=enforce needs a credential source: a readable MCP_TOKENS_FILE, or the MCP_ASSERTION_* settings.'
      );
    }
  }

  private record(
    req: IncomingMessage,
    route: string,
    outcome: 'ok' | 'would-refuse' | 'refused',
    reason: Reason | '-',
    label: string | undefined
  ): void {
    const method = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(req.method ?? '')
      ? req.method
      : 'OTHER';
    this.log.line(
      `outcome=${outcome} reason=${reason} label=${label ?? '-'} method=${method} route=${route}` +
        ` from=${req.socket.remoteAddress ?? '-'} client=${clientClass(req.headers['user-agent'])}`
    );
  }

  /**
   * Set the CORS headers of /mcp. A listed origin is echoed. An unlisted one is refused in enforce
   * mode (no allow-origin header at all) and keeps the open header in log mode.
   */
  cors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    res.setHeader('Vary', 'Origin');
    if (origin && this.allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    } else if (this.mode === 'log') {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Mcp-Session-Id, Authorization');
  }

  private originRefused(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    return origin !== undefined && !this.allowedOrigins.has(origin);
  }

  /** A preflight for /mcp. Returns false after answering a refused one. */
  preflight(req: IncomingMessage, res: ServerResponse): boolean {
    if (!this.originRefused(req)) return true;
    const outcome = this.mode === 'enforce' ? 'refused' : 'would-refuse';
    this.record(req, '/mcp', outcome, 'origin', undefined);
    if (this.mode === 'log') return true;
    res.writeHead(403);
    res.end();
    return false;
  }

  /** The query-string rule for the routes that need no credential. False after a refusal. */
  checkQuery(req: IncomingMessage, res: ServerResponse, route: Route): boolean {
    if (!hasQueryToken(req)) return true;
    if (this.mode === 'log') {
      this.record(req, route.name, 'would-refuse', 'query', undefined);
      return true;
    }
    this.record(req, route.name, 'refused', 'query', undefined);
    this.refuse(res, route, 'query');
    return false;
  }

  private sessionFrom(req: IncomingMessage): { id: string; label: string } | undefined {
    const value = sessionCookie(req);
    if (!value) return undefined;
    const id = sha256(value).toString('hex');
    const session = this.sessions.get(id);
    if (!session) return undefined;
    const now = Date.now();
    const entry = this.tokens
      .current()
      .find((e) => e.scopes.includes('browser') && timingSafeEqual(e.hash, session.keyHash));
    if (
      !entry ||
      now - session.created >= SESSION_ABSOLUTE ||
      now - session.lastSeen >= SESSION_IDLE
    ) {
      this.sessions.delete(id);
      return undefined;
    }
    session.lastSeen = now;
    return { id, label: entry.name };
  }

  private async fromAssertion(req: IncomingMessage): Promise<Credential | undefined> {
    if (!this.assertion) return undefined;
    const value = req.headers[this.assertion.config.header];
    if (typeof value !== 'string' || !value) return undefined;
    const subject = await this.assertion.verify(value);
    if (subject === undefined) return { problem: 'bad' };
    return { identity: `assertion:${subject}`, label: 'assertion' };
  }

  /** Order: a valid assertion, else the bearer token, else (task API only) the session cookie. */
  private async identify(req: IncomingMessage, scope: 'mcp' | 'tasks'): Promise<Credential> {
    const asserted = await this.fromAssertion(req);
    if (asserted?.identity) return asserted;

    const authorization = req.headers.authorization;
    if (authorization !== undefined) {
      const bearer = /^bearer(?:\s+(.*))?$/i.exec(authorization.trim());
      if (bearer) {
        const value = (bearer[1] ?? '').trim();
        if (!value) return { problem: 'bad', emptyBearer: true };
        const matches = this.tokens.match(value);
        // 浏览器密钥只能用于登录，任何情况下都不能当作 bearer 使用
        const usable = matches.some((e) => e.scopes.includes('browser'))
          ? undefined
          : matches.find((e) => e.scopes.includes(scope));
        if (usable) return { identity: `token:${usable.label}`, label: usable.name };
        return { problem: 'bad', label: matches[0]?.name };
      }
    }

    if (scope === 'tasks' && sessionCookie(req) !== undefined) {
      const session = this.sessionFrom(req);
      if (!session) return { problem: 'bad' };
      return { identity: `session:${session.label}`, label: session.label, viaCookie: true };
    }

    return { problem: authorization !== undefined || asserted ? 'bad' : 'none' };
  }

  private refuse(res: ServerResponse, route: Route, reason: Reason): void {
    const status = reason === 'query' ? 400 : reason === 'origin' ? 403 : 401;
    const message =
      reason === 'query'
        ? 'A token is not accepted in the query string. Send it in the Authorization header.'
        : reason === 'origin'
          ? 'This origin is not allowed.'
          : 'A valid credential is required.';
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
    });
    res.end(
      JSON.stringify(
        route.scope === 'mcp'
          ? { jsonrpc: '2.0', error: { code: -32000, message }, id: null }
          : { error: message }
      )
    );
  }

  /**
   * Decide one request, before its body is read. A refusal is already answered when this returns.
   * sessionOwner is the identity that opened the MCP session the request names, if any.
   */
  async check(
    req: IncomingMessage,
    res: ServerResponse,
    route: Route,
    sessionOwner?: string
  ): Promise<Decision> {
    const credential = await this.identify(req, route.scope);
    if (credential.emptyBearer) {
      this.record(req, route.name, 'refused', 'bad', undefined);
      this.refuse(res, route, 'bad');
      return { allowed: false };
    }

    let reason: Reason | undefined;
    if (hasQueryToken(req)) reason = 'query';
    else if (route.scope === 'mcp' && this.originRefused(req)) reason = 'origin';
    else if (credential.problem) reason = credential.problem;
    else if (sessionOwner !== undefined && sessionOwner !== credential.identity) reason = 'bad';
    else if (route.write && credential.viaCookie && !originMatchesHost(req)) reason = 'origin';

    if (!reason) {
      this.record(req, route.name, 'ok', '-', credential.label);
    } else if (this.mode === 'log') {
      this.record(req, route.name, 'would-refuse', reason, credential.label);
    } else {
      this.record(req, route.name, 'refused', reason, credential.label);
      this.refuse(res, route, reason);
      return { allowed: false };
    }
    return { allowed: true, identity: credential.identity };
  }

  /** For the page: is this browser signed in (session cookie or identity proxy)? */
  async signedIn(req: IncomingMessage): Promise<boolean> {
    if (this.sessionFrom(req)) return true;
    return !!(await this.fromAssertion(req))?.identity;
  }

  /**
   * Exchange the browser key for a session. A correct key is always accepted, so failed attempts by
   * others can never keep the owner out; failures beyond the limit are answered 429.
   */
  login(
    req: IncomingMessage,
    key: unknown
  ): { status: 200; cookie: string } | { status: 401 } | { status: 429; retryAfter: number } {
    const now = Date.now();
    const entry =
      typeof key === 'string' && key.length >= MIN_KEY_LENGTH
        ? this.tokens.match(key).find((e) => e.scopes.includes('browser'))
        : undefined;
    if (!entry) {
      this.record(req, '/tasks/api/login', 'refused', 'bad', undefined);
      this.failures = this.failures.filter((t) => now - t < MINUTE);
      if (this.failures.length >= LOGIN_FAILURES_PER_MINUTE) {
        return { status: 429, retryAfter: Math.ceil((this.failures[0] + MINUTE - now) / 1000) };
      }
      this.failures.push(now);
      return { status: 401 };
    }
    this.dropSession(req);
    for (const [id, s] of this.sessions) {
      if (now - s.created >= SESSION_ABSOLUTE || now - s.lastSeen >= SESSION_IDLE) {
        this.sessions.delete(id);
      }
    }
    const value = randomBytes(32).toString('base64url');
    this.sessions.set(sha256(value).toString('hex'), {
      keyHash: entry.hash,
      created: now,
      lastSeen: now,
    });
    this.record(req, '/tasks/api/login', 'ok', '-', entry.name);
    return { status: 200, cookie: cookieHeader(value, SESSION_ABSOLUTE / 1000) };
  }

  private dropSession(req: IncomingMessage): void {
    const value = sessionCookie(req);
    if (value) this.sessions.delete(sha256(value).toString('hex'));
  }

  /** Delete the session and return the Set-Cookie header that removes the cookie. */
  logout(req: IncomingMessage): string {
    this.dropSession(req);
    return cookieHeader('', 0);
  }
}

function cookieHeader(value: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

/**
 * Read the settings. Returns undefined when authentication is off. Throws on an unknown mode or an
 * unusable setting, so that a mistake stops the server instead of leaving it open.
 */
export function createAuth(
  env: NodeJS.ProcessEnv,
  write: (msg: string) => void
): AuthGate | undefined {
  const mode = (env.MCP_AUTH_MODE ?? '').trim() || 'off';
  if (mode === 'off') return undefined;
  if (mode !== 'log' && mode !== 'enforce') {
    throw new Error(`MCP_AUTH_MODE must be off, log or enforce, got ${JSON.stringify(mode)}.`);
  }

  const allowedOrigins = (env.MCP_ALLOWED_ORIGINS ?? '').split(/[\s,]+/).filter(Boolean);
  for (const origin of allowedOrigins) {
    let normal: string | undefined;
    try {
      normal = new URL(origin).origin;
    } catch {
      normal = undefined;
    }
    if (normal !== origin) {
      throw new Error(
        `MCP_ALLOWED_ORIGINS: ${JSON.stringify(origin)} is not an origin (scheme://host[:port]).`
      );
    }
  }

  const names = ['HEADER', 'ISSUER', 'AUDIENCE', 'JWKS_URL'].map((n) => `MCP_ASSERTION_${n}`);
  const values = names.map((n) => (env[n] ?? '').trim());
  let assertion: AssertionConfig | undefined;
  if (values.some(Boolean)) {
    if (!values.every(Boolean)) {
      throw new Error(`Set all of ${names.join(', ')}, or none of them.`);
    }
    const [header, issuer, audience, jwksUrl] = values;
    const url = new URL(jwksUrl);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new Error('MCP_ASSERTION_JWKS_URL must be an https address.');
    }
    assertion = { header: header.toLowerCase(), issuer, audience, jwksUrl };
  }

  return new AuthGate(
    { mode, tokensFile: env.MCP_TOKENS_FILE?.trim() || undefined, allowedOrigins, assertion },
    write
  );
}
