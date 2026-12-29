// Run after `npm run build`: npm run test:auth
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import vm from 'node:vm';
import {
  ROOT,
  allOutput,
  bearer,
  cookieOf,
  distModule,
  hash,
  initialize,
  login,
  mcpHeaders,
  secret,
  startServer,
  stopAll,
  tempDir,
  tokenFile,
  writeHeaders,
} from './helpers.mjs';

const DAY = 24 * 3600e3;
const planted = [];
const plant = (v) => (planted.push(v), v);

const files = [];
const newTokenFile = () => {
  const f = tokenFile();
  files.push(f);
  Object.values(f.tokens).forEach(plant);
  return f;
};

/** Every data route: [method, path, headers, body]. */
const taskRoutes = [
  ['GET', '/tasks/api/rows', {}, undefined],
  ['POST', '/tasks/api/add', writeHeaders, {}],
  ['POST', '/tasks/api/update', writeHeaders, {}],
];
const mcpRoutes = [
  ['POST', '/mcp', mcpHeaders, initialize],
  ['GET', '/mcp', { Accept: 'text/event-stream' }, undefined],
  ['DELETE', '/mcp', {}, undefined],
];
const allRoutes = [...mcpRoutes, ...taskRoutes];

const send = (server, [method, path, headers, body], extra = {}, suffix = '') =>
  server.call(method, path + suffix, { headers: { ...headers, ...extra }, body, headersOnly: method === 'GET' && path === '/mcp' });

async function openSession(server, token) {
  const res = await server.call('POST', '/mcp', {
    headers: { ...mcpHeaders, ...(token ? bearer(token) : {}) },
    body: initialize,
  });
  assert.equal(res.status, 200);
  return plant(res.headers['mcp-session-id']);
}

const listTools = (server, session, token) =>
  server.call('POST', '/mcp', {
    headers: { ...mcpHeaders, 'Mcp-Session-Id': session, ...(token ? bearer(token) : {}) },
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  });

after(async () => {
  await stopAll();
  files.forEach((f) => f.remove());
});

describe('enforce', () => {
  let file, server, t;
  before(async () => {
    file = newTokenFile();
    t = file.tokens;
    server = await startServer({
      MCP_AUTH_MODE: 'enforce',
      MCP_TOKENS_FILE: file.path,
      MCP_ALLOWED_ORIGINS: 'https://listed.example',
    });
  });
  after(() => server.stop());

  test('no credential: 401 with WWW-Authenticate, and SiYuan sees nothing', async () => {
    const calls = server.stub.calls.length;
    for (const route of allRoutes) {
      const res = await send(server, route);
      assert.equal(res.status, 401, `${route[0]} ${route[1]}`);
      assert.equal(res.headers['www-authenticate'], 'Bearer');
    }
    assert.equal(server.stub.calls.length, calls);
  });

  test('wrong token: 401', async () => {
    for (const route of allRoutes) {
      assert.equal((await send(server, route, bearer(plant(secret())))).status, 401, route[1]);
    }
  });

  test('right token, wrong scope: 401', async () => {
    for (const route of mcpRoutes) assert.equal((await send(server, route, bearer(t.tasks))).status, 401);
    for (const route of taskRoutes) assert.equal((await send(server, route, bearer(t.mcp))).status, 401);
  });

  test('right token is accepted on its own routes', async () => {
    assert.equal((await send(server, taskRoutes[0], bearer(t.tasks))).status, 200);
    assert.equal((await send(server, taskRoutes[0], bearer(t.both))).status, 200);
    assert.equal((await send(server, taskRoutes[1], bearer(t.both))).status, 400); // reached add
    await openSession(server, t.mcp);
    await openSession(server, t.both);
  });

  test('a hash sent as bearer: 401', async () => {
    for (const route of allRoutes) {
      assert.equal((await send(server, route, bearer(plant(hash(t.both))))).status, 401, route[1]);
    }
  });

  test('a browser key sent as bearer: 401', async () => {
    for (const route of allRoutes) {
      assert.equal((await send(server, route, bearer(t.key))).status, 401, route[1]);
    }
  });

  test('empty bearer: 401', async () => {
    for (const route of allRoutes) {
      for (const value of ['Bearer', 'Bearer ', 'bearer    ']) {
        assert.equal((await send(server, route, { Authorization: value })).status, 401, `${route[1]} "${value}"`);
      }
    }
  });

  test('token in the query string: 400, even with a valid header', async () => {
    for (const route of allRoutes) {
      for (const name of ['token', 'access_token']) {
        const res = await send(server, route, bearer(t.both), `?${name}=${plant(secret())}`);
        assert.equal(res.status, 400, `${route[0]} ${route[1]} ${name}`);
      }
    }
    const res = await server.call('GET', `/tasks/api/session?token=${plant(secret())}`);
    assert.equal(res.status, 400);
  });

  test('refused before the body is read', async () => {
    const res = await server.call('POST', '/mcp', { headers: mcpHeaders, body: `{"x": ${plant(secret())}` });
    assert.equal(res.status, 401);
  });

  test('an MCP session is bound to the label that opened it', async () => {
    const session = await openSession(server, t.both);
    assert.equal((await listTools(server, session, t.mcp)).status, 401);
    assert.equal((await listTools(server, session)).status, 401);
    assert.equal((await listTools(server, session, t.both)).status, 200);
    const del = await server.call('DELETE', '/mcp', {
      headers: { 'Mcp-Session-Id': session, ...bearer(t.mcp) },
    });
    assert.equal(del.status, 401);
    assert.equal((await listTools(server, session, t.both)).status, 200);
  });

  test('CORS: another origin gets 403 and no allow-origin; a listed one is echoed', async () => {
    for (const method of ['OPTIONS', 'POST', 'DELETE']) {
      const res = await server.call(method, '/mcp', {
        headers: { ...mcpHeaders, ...bearer(t.both), Origin: 'https://other.example' },
        body: method === 'POST' ? initialize : undefined,
      });
      assert.equal(res.status, 403, method);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    }
    const preflight = await server.call('OPTIONS', '/mcp', { headers: { Origin: 'https://listed.example' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'https://listed.example');
    assert.match(preflight.headers['access-control-allow-headers'], /Authorization/);
    const none = await server.call('POST', '/mcp', { headers: mcpHeaders, body: initialize });
    assert.equal(none.headers['access-control-allow-origin'], undefined);
  });

  test('the task API sends no CORS headers', async () => {
    const res = await server.call('OPTIONS', '/tasks/api/add', { headers: { Origin: 'https://other.example' } });
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    assert.equal(res.status, 404); // OPTIONS is not a credential check
  });

  test('session endpoint: only mode and signedIn', async () => {
    const res = await server.call('GET', '/tasks/api/session');
    assert.deepEqual(res.json, { mode: 'enforce', signedIn: false });
  });

  test('sign-in: cookie attributes, random value, no key in it', async () => {
    const res = await login(server, t.key);
    assert.equal(res.status, 200);
    const cookie = res.headers['set-cookie'][0];
    const parts = cookie.split('; ');
    assert.match(parts[0], /^__Host-tasks=[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(parts.slice(1), ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=2592000']);
    const value = plant(parts[0].split('=')[1]);
    assert.notEqual(value, t.key);
    assert.notEqual(cookieOf(await login(server, t.key)), parts[0]);

    const headers = { Cookie: cookieOf(res) };
    assert.equal((await send(server, taskRoutes[0], headers)).status, 200);
    assert.deepEqual((await server.call('GET', '/tasks/api/session', { headers })).json, {
      mode: 'enforce',
      signedIn: true,
    });
    for (const route of mcpRoutes) assert.equal((await send(server, route, headers)).status, 401);
    assert.equal((await send(server, taskRoutes[0], bearer(value))).status, 401);
  });

  test('sign-in needs a browser key: tokens, short and wrong values are refused', async () => {
    for (const key of [t.both, t.tasks, plant(secret() + 'zzzzz'), hash(t.key), 'short', '', 7, undefined]) {
      assert.equal((await login(server, key)).status, 401, String(key).slice(0, 6));
    }
  });

  test('sign-in needs the header, JSON, a matching Origin and a small body', async () => {
    const good = { ...writeHeaders, Origin: server.origin };
    const post = (headers, body = { key: t.key }) => server.call('POST', '/tasks/api/login', { headers, body });
    const { 'X-Tasks-Client': _h, ...noHeader } = good;
    const { Origin: _o, ...noOrigin } = good;
    assert.equal((await post(noHeader)).status, 403);
    assert.equal((await post(noOrigin)).status, 403);
    assert.equal((await post({ ...good, Origin: 'https://other.example' })).status, 403);
    assert.equal((await post({ ...good, Origin: 'null' })).status, 403);
    assert.equal((await post({ ...good, 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post(good, { key: t.key, pad: 'x'.repeat(1100) })).status, 413);
  });

  test('a cookie write needs the X-Tasks-Client header and a matching Origin', async () => {
    const cookie = cookieOf(await login(server, t.key));
    for (const [method, path] of taskRoutes.slice(1)) {
      const write = async (headers) =>
        (await server.call(method, path, { headers: { Cookie: cookie, ...headers }, body: {} })).status;
      assert.equal(await write({ 'Content-Type': 'application/json', Origin: server.origin }), 403);
      assert.equal(await write(writeHeaders), 403);
      assert.equal(await write({ ...writeHeaders, Origin: 'https://other.example' }), 403);
      assert.equal(await write({ ...writeHeaders, Origin: server.origin }), 400); // reached the handler
    }
  });

  test('logout deletes the session, clears the cookie, and may be repeated', async () => {
    const cookie = cookieOf(await login(server, t.key));
    const headers = { ...writeHeaders, Origin: server.origin, Cookie: cookie };
    const noOrigin = await server.call('POST', '/tasks/api/logout', {
      headers: { ...writeHeaders, Cookie: cookie },
      body: {},
    });
    assert.equal(noOrigin.status, 403);
    const noHeader = await server.call('POST', '/tasks/api/logout', {
      headers: { 'Content-Type': 'application/json', Origin: server.origin, Cookie: cookie },
      body: {},
    });
    assert.equal(noHeader.status, 403);
    assert.equal((await send(server, taskRoutes[0], { Cookie: cookie })).status, 200);
    for (let i = 0; i < 2; i++) {
      const res = await server.call('POST', '/tasks/api/logout', { headers, body: {} });
      assert.equal(res.status, 200);
      assert.match(res.headers['set-cookie'][0], /^__Host-tasks=; .*Max-Age=0$/);
    }
    assert.equal((await send(server, taskRoutes[0], { Cookie: cookie })).status, 401);
  });

  test('signing in again drops the session the cookie named', async () => {
    const old = cookieOf(await login(server, t.key));
    const next = cookieOf(await login(server, t.key, { Cookie: old }));
    assert.equal((await send(server, taskRoutes[0], { Cookie: old })).status, 401);
    assert.equal((await send(server, taskRoutes[0], { Cookie: next })).status, 200);
  });

  test('sign-in page: the panel is in the page', async () => {
    const res = await server.call('GET', '/tasks');
    assert.equal(res.status, 200);
    assert.match(res.body, /id="signin-form"/);
    assert.match(res.body, /Make a hash/);
  });
});

describe('sessions and limits', () => {
  let file, server, t;
  before(async () => {
    file = newTokenFile();
    t = file.tokens;
    server = await startServer({ MCP_AUTH_MODE: 'enforce', MCP_TOKENS_FILE: file.path });
  });
  after(() => server.stop());
  const rows = async (cookie) => (await send(server, taskRoutes[0], { Cookie: cookie })).status;
  const signIn = async () => {
    const res = await login(server, t.key);
    assert.equal(res.status, 200);
    plant(cookieOf(res).split('=')[1]);
    return cookieOf(res);
  };

  test('idle expiry: 14 days', async () => {
    // Both stay under the 30-day absolute limit, so only the idle rule is in play.
    const used = await signIn();
    const unused = await signIn();
    await server.advance(10 * DAY);
    assert.equal(await rows(used), 200);
    await server.advance(4 * DAY + 1000);
    assert.equal(await rows(unused), 401);
    assert.equal(await rows(used), 200); // use restarts the idle time
    await server.advance(14 * DAY + 1000);
    assert.equal(await rows(used), 401);
  });

  test('absolute expiry: 30 days, however busy', async () => {
    const cookie = await signIn();
    for (let i = 0; i < 2; i++) {
      await server.advance(10 * DAY);
      assert.equal(await rows(cookie), 200);
    }
    await server.advance(10 * DAY + 1000);
    assert.equal(await rows(cookie), 401);
  });

  test('removing the key line revokes its sessions at once', async () => {
    const cookie = await signIn();
    assert.equal(await rows(cookie), 200);
    file.write(file.lines.filter((l) => !l.startsWith('owner ')).join('\n'));
    assert.equal(await rows(cookie), 401);
    file.write(file.lines.join('\n'));
    assert.equal(await rows(cookie), 401);
  });

  test('a restart ends every session', async () => {
    const cookie = await signIn();
    const second = await startServer({ MCP_AUTH_MODE: 'enforce', MCP_TOKENS_FILE: file.path });
    assert.equal((await send(second, taskRoutes[0], { Cookie: cookie })).status, 401);
    await second.stop();
  });

  test('failed sign-ins beyond 20 a minute get 429; the right key still signs in', async () => {
    await server.advance(2 * 60e3);
    const statuses = [];
    let last;
    for (let i = 0; i < 23; i++) {
      last = await login(server, plant(secret() + 'wrong'));
      statuses.push(last.status);
    }
    assert.deepEqual(statuses, [...Array(20).fill(401), 429, 429, 429]);
    assert.ok(Number(last.headers['retry-after']) >= 1 && Number(last.headers['retry-after']) <= 60);
    await signIn();
    await server.advance(61e3);
    assert.equal((await login(server, secret() + 'wrong')).status, 401);
  });
});

describe('log mode', () => {
  let file, server, t;
  before(async () => {
    file = newTokenFile();
    t = file.tokens;
    server = await startServer({ MCP_AUTH_MODE: 'log', MCP_TOKENS_FILE: file.path });
  });
  after(() => server.stop());

  test('refuses nothing without a credential, and says what it would refuse', async () => {
    assert.equal((await send(server, taskRoutes[0])).status, 200);
    assert.equal((await send(server, taskRoutes[0], bearer(plant(secret())))).status, 200);
    assert.equal((await send(server, taskRoutes[0], {}, `?token=${plant(secret())}`)).status, 200);
    await openSession(server);
    const other = await server.call('OPTIONS', '/mcp', { headers: { Origin: 'https://other.example' } });
    assert.equal(other.status, 204);
    assert.equal(other.headers['access-control-allow-origin'], '*');
    const lines = (await server.lines()).join('\n');
    for (const reason of ['none', 'bad', 'query', 'origin']) {
      assert.match(lines, new RegExp(`outcome=would-refuse reason=${reason} `));
    }
    assert.doesNotMatch(lines, /outcome=refused/);
  });

  test('offers sign-in: the panel is served, session says not signed in, the list loads', async () => {
    assert.match((await server.call('GET', '/tasks')).body, /id="signin-form"/);
    assert.deepEqual((await server.call('GET', '/tasks/api/session')).json, { mode: 'log', signedIn: false });
    const cookie = cookieOf(await login(server, t.key));
    assert.equal((await send(server, taskRoutes[0], { Cookie: cookie })).status, 200);
    assert.match((await server.lines()).join('\n'), /outcome=ok reason=- label=owner .*route=\/tasks\/api\/rows/);
  });

  test('a query token on the sign-in routes is logged, not refused', async () => {
    const res = await server.call('GET', `/tasks/api/session?token=${plant(secret())}`);
    assert.equal(res.status, 200);
    assert.match((await server.lines()).join('\n'), /reason=query .*route=\/tasks\/api\/session/);
  });

  test('empty bearer is still refused', async () => {
    for (const route of allRoutes) {
      assert.equal((await send(server, route, { Authorization: 'Bearer ' })).status, 401, route[1]);
    }
    const res = await server.call('POST', '/mcp', {
      headers: { ...mcpHeaders, Authorization: 'Bearer ', Origin: 'https://other.example' },
      body: initialize,
    });
    assert.equal(res.status, 401);
  });

  test('a browser key as bearer is would-refuse, never ok', async () => {
    const before = (await server.lines()).length;
    for (const route of allRoutes) await send(server, route, bearer(t.key));
    const fresh = (await server.lines()).slice(before);
    assert.ok(fresh.length >= 4);
    for (const line of fresh) assert.match(line, /outcome=would-refuse/);
  });

  test('success records the label; repeats collapse to one line with a count', async () => {
    await server.advance(2 * 60e3);
    const mine = async () => (await server.lines()).filter((l) => l.includes('label=onlytasks '));
    for (let i = 0; i < 5; i++) await send(server, taskRoutes[0], bearer(t.tasks));
    assert.equal((await mine()).length, 1);
    await server.advance(61e3);
    await send(server, taskRoutes[0], bearer(t.tasks));
    const lines = await mine();
    assert.equal(lines.length, 2);
    assert.match(lines[1], / repeats=4$/);
  });

  test('the log line carries a fixed client class, not the user agent', async () => {
    const agent = plant(`curl/${secret()}`);
    await send(server, taskRoutes[0], { ...bearer(t.both), 'User-Agent': agent, 'X-Other': plant(secret()) });
    assert.match((await server.lines()).join('\n'), /label=both .*client=curl/);
  });

  test('a body that does not parse is not quoted in the log', async () => {
    const body = `zz${secret()}`;
    const res = await server.call('POST', '/mcp', { headers: { ...mcpHeaders, ...bearer(t.both) }, body });
    assert.equal(res.status, 400);
    await server.lines();
    assert.match(server.output(), /Request error: SyntaxError$/m);
    assert.ok(!server.output().includes(body.slice(0, 8)));
    plant(body);
  });
});

describe('token file', () => {
  test('two lines per label while rotating; reload; bad file keeps the last set; empty accepts nothing', async () => {
    const file = newTokenFile();
    const [a, b] = [plant(secret()), plant(secret())];
    file.write(`# comment\njob tasks ${hash(a)}\njob tasks ${hash(b)}\n`);
    const server = await startServer({ MCP_AUTH_MODE: 'enforce', MCP_TOKENS_FILE: file.path });
    const status = async (token) => (await send(server, taskRoutes[0], bearer(token))).status;
    assert.equal(await status(a), 200);
    assert.equal(await status(b), 200);
    const lines = (await server.lines()).join('\n');
    assert.match(lines, /label=job#1 /);
    assert.match(lines, /label=job#2 /);

    file.write(`job tasks ${hash(b)}\n`);
    assert.equal(await status(a), 401);
    assert.equal(await status(b), 200);

    for (const bad of ['job tasks nothex\n', `job browser,tasks ${hash(a)}\n`, `job admin ${hash(a)}\n`]) {
      file.write(bad);
      assert.equal(await status(b), 200, bad);
      assert.equal(await status(a), 401, bad);
    }
    assert.match(server.output(), /token file line 1: .*keeping the last good set/);

    file.write('');
    assert.equal(await status(b), 401);
    await server.stop();
  });
});

describe('one key on a browser line and an API line', () => {
  test('is never accepted as a bearer token', async () => {
    const file = newTokenFile();
    const key = plant(secret() + 'abcde');
    file.write(`x browser ${hash(key)}\ny mcp,tasks ${hash(key)}\n`);
    const server = await startServer({ MCP_AUTH_MODE: 'enforce', MCP_TOKENS_FILE: file.path });
    for (const route of allRoutes) {
      assert.equal((await send(server, route, bearer(key))).status, 401, route[1]);
    }
    assert.equal((await login(server, key)).status, 200);
    await server.stop();
  });
});

describe('a request target that does not parse', () => {
  /** Send one request line as written, which http.request would not allow. */
  const raw = (port, target) =>
    new Promise((ok, fail) => {
      let text = '';
      const socket = connect(port, '127.0.0.1', () =>
        socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)
      );
      socket.on('data', (c) => (text += c));
      socket.on('error', fail);
      socket.on('close', () => ok(text));
    });
  const targets = ['//[', '//', 'http://['];

  for (const mode of ['off', 'enforce']) {
    test(`${mode}: answered 400 with a fixed body, and the server stays up`, async () => {
      const file = newTokenFile();
      const server = await startServer({ MCP_AUTH_MODE: mode, MCP_TOKENS_FILE: file.path });
      for (const target of targets) {
        const answer = await raw(server.port, target);
        assert.match(answer, /^HTTP\/1\.1 400 /, target);
        assert.ok(answer.includes('{"error":"Bad request target."}'), target);
        assert.equal((await server.call('GET', '/tasks')).status, 200, target);
      }
      await server.stop();
    });
  }

  test('without the task page: the MCP route does not parse it, and the server stays up', async () => {
    const server = await startServer({ TASKS_AV_ID: '', TASKS_VIEW_ID: '' });
    for (const target of targets) {
      assert.match(await raw(server.port, target), /^HTTP\/1\.1 404 /, target);
    }
    assert.equal((await server.call('OPTIONS', '/mcp')).status, 204);
    await server.stop();
  });
});

describe('input handling: an Origin that does not parse', () => {
  for (const mode of ['off', 'log', 'enforce']) {
    test(`${mode}: add and update answer 400 with a fixed body`, async () => {
      const file = newTokenFile();
      const server = await startServer({ MCP_AUTH_MODE: mode, MCP_TOKENS_FILE: file.path });
      for (const [method, path] of taskRoutes.slice(1)) {
        for (const origin of ['null', 'http://[', 'not an origin']) {
          const res = await server.call(method, path, {
            headers: { ...writeHeaders, ...bearer(file.tokens.both), Origin: origin },
            body: {},
          });
          assert.equal(res.status, 400, `${path} ${origin}`);
          assert.deepEqual(res.json, { error: 'Bad Origin header.' });
        }
      }
      assert.equal(server.stub.calls.length, 0);
      await server.stop();
    });
  }
});

describe('input handling: the size of an MCP request body', () => {
  const CAP = 32 * 1024 * 1024;
  /** A valid initialize request of exactly the given size. */
  const sized = (size) => {
    const text = JSON.stringify({ ...initialize, params: { ...initialize.params, pad: '' } });
    return text.replace('"pad":""', () => `"pad":"${'x'.repeat(size - text.length)}"`);
  };

  for (const mode of ['off', 'enforce']) {
    test(`${mode}: at the limit it is handled, over it 413 and the server stays up`, async () => {
      const file = newTokenFile();
      const server = await startServer({ MCP_AUTH_MODE: mode, MCP_TOKENS_FILE: file.path });
      const headers = { ...mcpHeaders, ...bearer(file.tokens.both) };
      const post = (body, extra = {}) => server.call('POST', '/mcp', { headers: { ...headers, ...extra }, body });
      assert.equal((await post(sized(CAP))).status, 200);
      for (const extra of [{}, { 'Transfer-Encoding': 'chunked' }]) {
        const res = await post(sized(CAP + 1), extra);
        assert.equal(res.status, 413);
        assert.equal(res.headers.connection, 'close');
        assert.deepEqual(res.json, {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Request body too large.' },
          id: null,
        });
      }
      assert.equal((await post(initialize)).status, 200);
      await server.stop();
    });
  }
});

/** POST /mcp with the body written in the given pieces; answers as text. */
const rawPost = (port, headers, pieces) =>
  new Promise((ok, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/mcp',
        headers: { ...headers, 'Transfer-Encoding': 'chunked' },
        agent: false,
      },
      (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (out += c));
        res.on('end', () => ok({ status: res.statusCode, body: out }));
      }
    );
    req.on('error', fail);
    for (const piece of pieces) req.write(piece);
    req.end();
  });

describe('input handling: what is read and what is answered', () => {
  test('a character split between two chunks of a request body arrives whole', async () => {
    const server = await startServer();
    const session = (await server.call('POST', '/mcp', { headers: mcpHeaders, body: initialize })).headers[
      'mcp-session-id'
    ];
    const name = 'zz€漢zz';
    const body = Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: {} } })
    );
    // One byte into the three-byte euro sign, and one byte into the character after it.
    const euro = body.indexOf(Buffer.from('€'));
    const cuts = [0, euro + 1, euro + 4, body.length];
    const text = await new Promise((ok, fail) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: server.port,
          method: 'POST',
          path: '/mcp',
          headers: { ...mcpHeaders, 'Mcp-Session-Id': session, 'Transfer-Encoding': 'chunked' },
          agent: false,
        },
        (res) => {
          let out = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (out += c));
          res.on('end', () => ok(out));
        }
      );
      req.on('error', fail);
      for (let i = 1; i < cuts.length; i++) req.write(body.subarray(cuts[i - 1], cuts[i]));
      req.end();
    });
    assert.ok(text.includes(name), text.slice(0, 300));
    await server.stop();
  });

  for (const mode of ['log', 'enforce']) {
    test(`${mode}: a write from another origin gets 403 with a fixed body`, async () => {
      const file = newTokenFile();
      const server = await startServer({ MCP_AUTH_MODE: mode, MCP_TOKENS_FILE: file.path });
      for (const [method, path] of taskRoutes.slice(1)) {
        const res = await server.call(method, path, {
          headers: { ...writeHeaders, ...bearer(file.tokens.both), Origin: 'https://other.example' },
          body: {},
        });
        assert.equal(res.status, 403, path);
        assert.deepEqual(res.json, { error: 'Cross-origin write refused.' });
      }
      await server.stop();
    });
  }
});

describe('input handling: a body that cannot be read, and a failing request', () => {
  const parseError = { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null };
  const bodies = {
    'not JSON': 'zzmarker{',
    'invalid UTF-8': Buffer.concat([
      Buffer.from('{"jsonrpc":"2.0","method":"zzmarker'),
      Buffer.from([0xc3, 0x28]),
      Buffer.from('"}'),
    ]),
    'byte order mark': Buffer.from('﻿{"zzmarker":1}'),
  };

  for (const mode of ['off', 'enforce']) {
    test(`${mode}: 400 with a fixed body, and the server stays up`, async () => {
      const file = newTokenFile();
      const server = await startServer({ MCP_AUTH_MODE: mode, MCP_TOKENS_FILE: file.path });
      const headers = { ...mcpHeaders, ...bearer(file.tokens.both) };
      for (const [name, body] of Object.entries(bodies)) {
        const res = await rawPost(server.port, headers, [Buffer.from(body)]);
        assert.equal(res.status, 400, name);
        assert.deepEqual(JSON.parse(res.body), parseError, name);
      }
      assert.equal((await server.call('POST', '/mcp', { headers, body: initialize })).status, 200);
      await server.stop();
    });
  }

  test('any other failure: 500 with a fixed body, the detail in the log only', async () => {
    const preload = new URL('./fail-request.mjs', import.meta.url).href;
    const server = await startServer({}, { preload });
    const res = await server.call('POST', '/mcp', { headers: mcpHeaders, body: initialize });
    assert.equal(res.status, 500);
    assert.equal(res.body, 'Internal Server Error');
    await server.lines();
    assert.match(server.output(), /Request error: Error: detail-for-the-log-only/);
    await server.stop();
  });
});

describe('input handling: collecting a body', () => {
  test('many small chunks are copied, not kept, and the limit holds', async () => {
    const { BodyBuffer } = await distModule('mcp-server/web/body.js');
    const body = new BodyBuffer(200_000);
    const chunk = Buffer.alloc(1);
    for (let i = 0; i < 200_000; i++) {
      chunk[0] = i % 251;
      body.add(chunk); // the same memory every time: a kept reference would show
    }
    assert.equal(body.bytes().length, 200_000);
    assert.ok(body.bytes().every((v, i) => v === i % 251));
    assert.equal(body.tooLarge, false);
    body.add(chunk);
    assert.equal(body.tooLarge, true);
    assert.equal(body.bytes().length, 0);
    body.add(chunk);
    assert.equal(body.bytes().length, 0);
  });
});

describe('identity-proxy assertion', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let jwks, server, fetches = 0;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = ({ header = {}, claims = {}, key = keys.privateKey, signature } = {}) => {
    const head = b64({ alg: 'RS256', kid: 'k1', ...header });
    const body = b64({
      iss: 'https://proxy.example',
      aud: ['app'],
      sub: 'user-1',
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    });
    return plant(`${head}.${body}.${signature ?? sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`);
  };
  const status = async (assertion, extra = {}) =>
    (await send(server, taskRoutes[0], { 'X-Proxy-Assertion': assertion, ...extra })).status;

  before(async () => {
    jwks = createServer((_req, res) => {
      fetches++;
      res.end(JSON.stringify({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1' }] }));
    });
    await new Promise((ok) => jwks.listen(0, '127.0.0.1', ok));
    server = await startServer({
      MCP_AUTH_MODE: 'enforce',
      MCP_ASSERTION_HEADER: 'X-Proxy-Assertion',
      MCP_ASSERTION_ISSUER: 'https://proxy.example',
      MCP_ASSERTION_AUDIENCE: 'app',
      MCP_ASSERTION_JWKS_URL: `http://127.0.0.1:${jwks.address().port}/keys`,
    });
  });
  after(async () => {
    await server.stop();
    jwks.close();
  });

  test('a valid one is accepted, whatever Authorization says', async () => {
    assert.equal(await status(jwt()), 200);
    assert.equal(await status(jwt(), bearer(plant(secret()))), 200);
    assert.equal(await status(jwt(), { Authorization: 'Bearer ' }), 200);
    assert.deepEqual(
      (await server.call('GET', '/tasks/api/session', { headers: { 'X-Proxy-Assertion': jwt() } })).json,
      { mode: 'enforce', signedIn: true }
    );
  });

  test('bad signature, issuer, audience, expiry, not-before or algorithm: 401', async () => {
    const past = Math.floor(Date.now() / 1000) - 10;
    const cases = {
      signature: jwt({ key: otherKeys.privateKey }),
      issuer: jwt({ claims: { iss: 'https://other.example' } }),
      audience: jwt({ claims: { aud: 'else' } }),
      expired: jwt({ claims: { exp: past } }),
      noExpiry: jwt({ claims: { exp: undefined } }),
      notYet: jwt({ claims: { nbf: past + 3600 } }),
      none: jwt({ header: { alg: 'none' }, signature: '' }),
      otherAlg: jwt({ header: { alg: 'RS512' } }),
    };
    for (const [name, token] of Object.entries(cases)) assert.equal(await status(token), 401, name);
  });

  test('an unknown key id refetches at most once a minute', async () => {
    await server.advance(2 * 60e3);
    const start = fetches;
    for (let i = 0; i < 5; i++) assert.equal(await status(jwt({ header: { kid: `x${i}` } })), 401);
    assert.equal(fetches, start + 1);
  });
});

describe('start-up', () => {
  const stops = async (env, message) => {
    const { code, output } = await startServer(env, { expectExit: true });
    assert.equal(code, 1, output);
    assert.match(output, message);
  };
  test('an unknown mode stops the server', () => stops({ MCP_AUTH_MODE: 'Enforced' }, /must be off, log or enforce/));
  test('enforce without a credential source stops the server', async () => {
    await stops({ MCP_AUTH_MODE: 'enforce' }, /needs a credential source/);
    await stops({ MCP_AUTH_MODE: 'enforce', MCP_TOKENS_FILE: '/nonexistent/tokens' }, /needs a credential source/);
  });
  test('unusable settings stop the server', async () => {
    await stops({ MCP_AUTH_MODE: 'log', MCP_ASSERTION_ISSUER: 'x' }, /Set all of/);
    const all = { MCP_AUTH_MODE: 'log', MCP_ASSERTION_HEADER: 'h', MCP_ASSERTION_ISSUER: 'i', MCP_ASSERTION_AUDIENCE: 'a' };
    await stops({ ...all, MCP_ASSERTION_JWKS_URL: 'http://keys.example/x' }, /must be an https/);
    await stops({ MCP_AUTH_MODE: 'log', MCP_ALLOWED_ORIGINS: '*' }, /is not an origin/);
  });
});

describe('off (default)', () => {
  for (const [name, env] of [['unset', {}], ['off', { MCP_AUTH_MODE: 'off' }]]) {
    test(`${name}: behaves as without authentication`, async () => {
      const server = await startServer(env);
      const { TASKS_PAGE_HTML } = await distModule('mcp-server/web/tasks-page.js');
      assert.equal((await server.call('GET', '/tasks')).body, TASKS_PAGE_HTML);
      assert.doesNotMatch(TASKS_PAGE_HTML, /signin/);
      assert.equal((await send(server, taskRoutes[0])).status, 200);
      assert.equal((await send(server, taskRoutes[0], { Authorization: 'Bearer ' }, '?token=x')).status, 200);
      for (const path of ['/tasks/api/session', '/tasks/api/login']) {
        const res = await server.call('GET', path);
        assert.equal(res.status, 404);
        assert.deepEqual(res.json, { error: `No GET ${path}.` });
      }
      const options = await server.call('OPTIONS', '/mcp', { headers: { Origin: 'https://other.example' } });
      assert.equal(options.status, 204);
      assert.equal(options.headers['access-control-allow-origin'], '*');
      assert.equal(options.headers['access-control-allow-headers'], 'Content-Type, Mcp-Session-Id');
      assert.equal(options.headers.vary, undefined);
      // Not planted: with authentication off the server logs session ids, as it always has.
      const opened = await server.call('POST', '/mcp', { headers: mcpHeaders, body: initialize });
      assert.equal(opened.status, 200);
      assert.equal((await listTools(server, opened.headers['mcp-session-id'])).status, 200);
      assert.doesNotMatch(server.output(), /auth: /);
      await server.stop();
    });
  }
});

describe('page script', () => {
  async function loadPage(state = { mode: 'enforce', signedIn: false }) {
    const { TASKS_PAGE_SIGNIN_HTML } = await distModule('mcp-server/web/tasks-page.js');
    const script = [...TASKS_PAGE_SIGNIN_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
    const elements = {};
    const element = () => ({
      value: '',
      textContent: '',
      hidden: false,
      style: {},
      listeners: {},
      addEventListener(type, fn) {
        this.listeners[type] = fn;
      },
      select() {},
    });
    const get = (id) => (elements[id] ??= element());
    const requests = [];
    vm.runInNewContext(script, {
      document: { getElementById: get, querySelector: get, addEventListener() {} },
      location: { pathname: '/tasks', reload() {} },
      window: { crypto: webcrypto },
      navigator: { clipboard: { writeText: async () => {} } },
      TextEncoder,
      Uint8Array,
      setInterval() {},
      fetch: async (url, init) => {
        requests.push({ url, init });
        return { ok: true, json: async () => state };
      },
    });
    await new Promise((ok) => setTimeout(ok, 20));
    const submit = async (id) => {
      get(id).listeners.submit({ preventDefault() {} });
      await new Promise((ok) => setTimeout(ok, 20));
    };
    return { get, requests, submit };
  }

  test('enforce, signed out: the panel replaces the list', async () => {
    const page = await loadPage();
    assert.equal(page.get('auth').hidden, false);
    assert.equal(page.get('list').style.display, 'none');
  });

  test('log, signed out: banner and list; signed in: neither', async () => {
    const out = await loadPage({ mode: 'log', signedIn: false });
    assert.equal(out.get('auth').hidden, false);
    assert.equal(out.get('list').style.display, '');
    const signed = await loadPage({ mode: 'enforce', signedIn: true });
    assert.equal(signed.get('auth').hidden, true);
    assert.equal(signed.get('list').style.display, '');
  });

  test('make a hash: matches node:crypto, sends nothing, refuses a short key', async () => {
    const page = await loadPage();
    const count = page.requests.length;
    const key = secret() + 'abcde';
    page.get('hash-key').value = key;
    await page.submit('hash-form');
    assert.equal(page.get('hash-out').value, hash(key));
    page.get('hash-key').value = 'x'.repeat(42);
    await page.submit('hash-form');
    assert.equal(page.get('hash-out').value, '');
    assert.match(page.get('hash-note').textContent, /Too short/);
    assert.equal(page.requests.length, count);
  });

  test('sign in posts the key with the write header', async () => {
    const page = await loadPage();
    page.get('signin-key').value = 'k';
    await page.submit('signin-form');
    const post = page.requests.find((r) => r.url === '/tasks/api/login');
    assert.equal(post.init.method, 'POST');
    assert.equal(post.init.headers['X-Tasks-Client'], '1');
    assert.equal(post.init.body, '{"key":"k"}');
  });
});

describe('token generator', () => {
  test('writes the token to a private file and prints only its hash', () => {
    const tmp = tempDir();
    const out = join(tmp.dir, 'token');
    const script = join(ROOT, 'scripts/make-token.mjs');
    const run = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
    const printed = run('job', 'mcp,tasks', out);
    const token = readFileSync(out, 'utf8');
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    assert.equal(printed, `job mcp,tasks ${hash(token)}\n`);
    assert.throws(() => run('job', 'mcp', out)); // never overwrites
    assert.throws(() => run('job', 'browser', join(tmp.dir, 'b')));
    assert.equal(readFileSync(out, 'utf8'), token);
    tmp.remove();
  });
});

// Last: everything every server above printed.
describe('logs', () => {
  test('no token, key, cookie, query value or header value was ever written', () => {
    const output = allOutput.join('\n');
    assert.ok(output.includes('auth: time='));
    assert.ok(planted.length > 30);
    for (const value of planted) assert.ok(!output.includes(value), `leaked: ${value.slice(0, 8)}…`);
    for (const text of ['Bearer ey', '__Host-tasks', 'stub-token', 'other.example', 'token=', 'curl/']) {
      assert.ok(!output.split('\n').some((l) => l.startsWith('[SiYuan-MCP]') && l.includes(text)), text);
    }
  });
});
