// Throwaway instances for the authentication tests: a stub SiYuan, the built HTTP server on a free
// port, and invented tokens. Nothing here talks to a real workspace.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DIST = resolve(ROOT, process.env.AUTH_TEST_DIST || 'dist');
const CLOCK = new URL('./clock.mjs', import.meta.url).href;
export const distModule = (path) => import(pathToFileURL(join(DIST, path)).href);

export const AV = '20990101000000-avtest1';
export const VIEW = '20990101000000-viewid1';

export const secret = () => randomBytes(32).toString('base64url');
export const hash = (v) => createHash('sha256').update(v).digest('hex');

/** Everything every server printed, for the final "no secrets in the log" test. */
export const allOutput = [];

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'auth-test-'));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

const listen = (server) =>
  new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));

export async function stubSiyuan() {
  const calls = [];
  const columns = [
    ['c-task', 'Task', 'block'],
    ['c-done', 'Done', 'checkbox'],
    ['c-doneat', 'Done date', 'date'],
    ['c-scope', 'Scope', 'mSelect'],
    ['c-touched', 'Last touched', 'date'],
  ].map(([id, name, type]) => ({ id, name, type, options: [] }));
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls.push(req.url);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const data = { viewID: VIEW, view: { columns, rows: [], rowCount: 0 } };
      res.end(JSON.stringify({ code: 0, msg: '', data }));
    });
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, calls, close: () => server.close() };
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((ok) => server.close(ok));
  return port;
}

/** Servers still running, so that a failed test cannot leave one behind. */
const running = new Set();
export const stopAll = () => Promise.all([...running].map((stop) => stop()));

export async function startServer(env = {}, { dist = DIST, expectExit = false, preload } = {}) {
  const stub = await stubSiyuan();
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ['--import', CLOCK, ...(preload ? ['--import', preload] : []), join(dist, 'mcp-server/bin/http.js')],
    {
      cwd: tmpdir(),
      env: {
        PATH: process.env.PATH,
        PORT: String(port),
        SIYUAN_TOKEN: 'stub-token',
        SIYUAN_BASE_URL: stub.url,
        TASKS_AV_ID: AV,
        TASKS_VIEW_ID: VIEW,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    }
  );
  let output = '';
  const exited = new Promise((ok) => child.on('exit', ok));
  const started = new Promise((ok, fail) => {
    const take = (chunk) => {
      output += chunk;
      if (output.includes('is running')) ok();
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    exited.then((code) => fail(new Error(`server exited ${code}: ${output}`)));
    setTimeout(() => fail(new Error(`server did not start: ${output}`)), 15000).unref();
  });
  const stop = async () => {
    running.delete(stop);
    child.kill('SIGKILL');
    await exited;
    stub.close();
    allOutput.push(output);
  };
  running.add(stop);
  if (expectExit) {
    const code = await Promise.race([exited, started.then(() => 'running')]);
    await stop();
    return { code, output };
  }
  await started;
  return {
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    stub,
    stop,
    output: () => output,
    /** Wait until stderr has been delivered, then return the auth log lines. */
    async lines() {
      await new Promise((ok) => setTimeout(ok, 100));
      return output.split('\n').filter((l) => l.includes('auth: time='));
    },
    advance(ms) {
      return new Promise((ok) => {
        child.once('message', ok);
        child.send({ advance: ms });
      });
    },
    call: (method, path, options) => call(port, method, path, options),
  };
}

export function call(port, method, path, { headers = {}, body, headersOnly = false } = {}) {
  return new Promise((ok, fail) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      if (headersOnly) {
        ok({ status: res.statusCode, headers: res.headers, body: '' });
        res.destroy();
        return;
      }
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        ok({ status: res.statusCode, headers: res.headers, body: text, json });
      });
    });
    req.on('error', fail);
    req.end(data);
  });
}

export const bearer = (token) => ({ Authorization: `Bearer ${token}` });

export const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};
export const mcpHeaders = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};
export const writeHeaders = { 'Content-Type': 'application/json', 'X-Tasks-Client': '1' };

/** A token file holding one token per class, plus a browser key. */
export function tokenFile() {
  const tmp = tempDir();
  const tokens = { both: secret(), mcp: secret(), tasks: secret(), key: secret() + 'abcde' };
  const lines = [
    `both mcp,tasks ${hash(tokens.both)}`,
    `onlymcp mcp ${hash(tokens.mcp)}`,
    `onlytasks tasks ${hash(tokens.tasks)}`,
    `owner browser ${hash(tokens.key)}`,
  ];
  const path = join(tmp.dir, 'tokens');
  const write = (content) => writeFileSync(path, content);
  write(lines.join('\n') + '\n');
  return { ...tmp, path, tokens, lines, write };
}

export async function login(server, key, headers = {}) {
  return server.call('POST', '/tasks/api/login', {
    headers: { ...writeHeaders, Origin: server.origin, ...headers },
    body: { key },
  });
}

/** The "name=value" part of the Set-Cookie header. */
export const cookieOf = (res) => (res.headers['set-cookie']?.[0] ?? '').split(';')[0];
