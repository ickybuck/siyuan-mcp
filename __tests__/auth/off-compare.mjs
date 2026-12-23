// Compare the server with authentication off against a build of an earlier version: the same fixed
// list of requests must get the same status, headers and body (date and session id aside).
//
//   npm run build
//   node __tests__/auth/off-compare.mjs <dist directory of a build of the earlier version>
//
// The earlier build must sit where its imports resolve, for example under this repository's tmp/.
import { resolve } from 'node:path';
import { DIST, initialize, mcpHeaders, startServer } from './helpers.mjs';

const earlier = process.argv[2];
if (!earlier) {
  console.error('Usage: node __tests__/auth/off-compare.mjs <earlier dist directory>');
  process.exit(2);
}

const json = { 'Content-Type': 'application/json', 'X-Tasks-Client': '1' };
const requests = [
  ['GET', '/tasks'],
  ['GET', '/tasks/'],
  ['GET', '/tasks/favicon.svg'],
  ['GET', '/tasks/favicon.ico'],
  ['GET', '/tasks/api/rows'],
  ['GET', '/tasks/api/rows?status=nope&token=x', { Authorization: 'Bearer ' }],
  ['POST', '/tasks/api/add', json, {}],
  ['POST', '/tasks/api/update', json, {}],
  ['POST', '/tasks/api/add', { 'Content-Type': 'application/json' }, {}],
  ['POST', '/tasks/api/add', { 'X-Tasks-Client': '1' }, 'x'],
  ['POST', '/tasks/api/add', { ...json, Origin: 'https://other.example' }, {}],
  ['POST', '/tasks/api/add', json, 'not json'],
  ['GET', '/tasks/api/session'],
  ['POST', '/tasks/api/login', json, { key: 'x' }],
  ['POST', '/tasks/api/logout', json, {}],
  ['OPTIONS', '/tasks/api/add', { Origin: 'https://other.example' }],
  ['OPTIONS', '/mcp', { Origin: 'https://other.example' }],
  ['OPTIONS', '/anything'],
  ['GET', '/anything'],
  ['GET', '/mcp?token=x'],
  ['GET', '/mcp'],
  ['DELETE', '/mcp', { 'Mcp-Session-Id': 'none' }],
  ['POST', '/mcp', mcpHeaders, initialize],
  ['POST', '/mcp', mcpHeaders, 'not json'],
  ['POST', '/mcp', { ...mcpHeaders, Authorization: 'Bearer x' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
  // A large body, just under the size limit.
  ['POST', '/mcp', mcpHeaders, { ...initialize, params: { ...initialize.params, pad: 'x'.repeat(32 * 1024 * 1024 - 1024) } }],
];

async function answers(dist) {
  const server = await startServer({}, { dist });
  const out = [];
  for (const [method, path, headers, body] of requests) {
    const res = await server.call(method, path, { headers, body });
    const { date: _date, 'mcp-session-id': _id, ...rest } = res.headers;
    out.push(JSON.stringify([method, path, res.status, rest, res.body]));
  }
  await server.stop();
  return out;
}

const before = await answers(resolve(earlier));
const after = await answers(DIST);
let different = 0;
before.forEach((line, i) => {
  if (line === after[i]) return;
  different++;
  console.log('DIFF', line.slice(0, 200), '\n ->', after[i].slice(0, 200));
});
console.log(`requests=${before.length} different=${different}`);
process.exitCode = different ? 1 : 0;
