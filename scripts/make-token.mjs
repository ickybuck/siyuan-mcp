#!/usr/bin/env node
/**
 * Make a bearer token for one caller.
 *
 *   node scripts/make-token.mjs <label> <mcp|tasks|mcp,tasks> <token-file>
 *
 * The token goes into <token-file> (new, mode 600, no newline) and is never printed. The line
 * printed is what to add to the server's MCP_TOKENS_FILE: it holds only the SHA-256 hash.
 */
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const [label, scope, file] = process.argv.slice(2);
if (!/^[A-Za-z0-9._-]{1,64}$/.test(label ?? '') || !['mcp', 'tasks', 'mcp,tasks'].includes(scope) || !file) {
  console.error('Usage: node scripts/make-token.mjs <label> <mcp|tasks|mcp,tasks> <token-file>');
  process.exit(2);
}

const token = randomBytes(32).toString('base64url');
writeFileSync(file, token, { flag: 'wx', mode: 0o600 });
console.log(`${label} ${scope} ${createHash('sha256').update(token).digest('hex')}`);
