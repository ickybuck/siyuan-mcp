/**
 * Unit tests for the task API's identifier guard. No SiYuan instance is needed: the guard runs
 * before the service reads or writes anything, and the stub below fails the test if it is reached.
 *
 * Build first (`npm run build`): like the integration tests, these import from dist/.
 * Run just these with: npm test -- __tests__/identifiers.test.ts
 *
 * Every number here is invented. Luhn-valid values are built at run time from obviously fake
 * prefixes, so no realistic identifier appears literally in the source.
 */

import { findIdentifiers, identifierRefusal, luhn, maskValue } from '../dist/mcp-server/web/identifiers.js';
import { TasksService } from '../dist/mcp-server/web/tasks.js';

/** Append the digit that makes `prefix` Luhn-valid. */
function withLuhn(prefix: string): string {
  for (let d = 0; d <= 9; d++) if (luhn(prefix + d)) return prefix + d;
  throw new Error('unreachable');
}

const FAKE_SIN = withLuhn('12345678'); // 9 digits, starts with 1
const FAKE_SIN_SPACED = `${FAKE_SIN.slice(0, 3)} ${FAKE_SIN.slice(3, 6)} ${FAKE_SIN.slice(6)}`;
const FAKE_SIN_DASHED = FAKE_SIN_SPACED.replace(/ /g, '-');
const FAKE_CARD = withLuhn('4' + '1'.repeat(14)); // 16 digits
const FAKE_CARD_GROUPED = FAKE_CARD.replace(/(\d{4})(?=\d)/g, '$1 ');
const FAKE_ACCOUNT = '9'.repeat(8);
const FAKE_POLICY = 'AB' + '0'.repeat(3) + '1'.repeat(4);

function badLuhn(valid: string): string {
  const last = Number(valid[valid.length - 1]);
  return valid.slice(0, -1) + String((last + 1) % 10);
}

describe('findIdentifiers: refused', () => {
  const cases: Array<[string, string, string]> = [
    ['bare SIN-like', `Check ${FAKE_SIN} on file`, 'sin'],
    ['spaced SIN-like', `number ${FAKE_SIN_SPACED} please`, 'sin'],
    ['dashed SIN-like', `id ${FAKE_SIN_DASHED}`, 'sin'],
    ['bare card-like', `card ends ${FAKE_CARD}`, 'card'],
    ['grouped card-like', `paid with ${FAKE_CARD_GROUPED}`, 'card'],
    ['account number', `Close account ${FAKE_ACCOUNT} this week`, 'account'],
    ['acct with no.', `acct no. ${FAKE_ACCOUNT}`, 'account'],
    ['policy alphanumeric', `Renew policy #${FAKE_POLICY}`, 'account'],
    ['plan number grouped', `plan number ${FAKE_ACCOUNT.slice(0, 4)}-${FAKE_ACCOUNT.slice(4)}`, 'account'],
    ['certificate', `certificate: ${FAKE_POLICY}`, 'account'],
    ['member', `Member ID ${FAKE_ACCOUNT}`, 'account'],
    ['folio', `folio ${FAKE_ACCOUNT}`, 'account'],
  ];
  test.each(cases)('%s', (_label, text, kind) => {
    const hits = findIdentifiers(text);
    expect(hits.map((h) => h.kind)).toContain(kind);
  });
});

describe('findIdentifiers: allowed', () => {
  const cases: Array<[string, string]> = [
    ['plain task', 'Call the plumber about the dripping tap'],
    ['email and name', 'Email jane.doe@example.com about the plan review'],
    ['date', 'Due 2026-01-31, follow up on the account'],
    ['timestamp', 'Ran at 2026-01-31T10:15:00Z'],
    ['SiYuan block id', 'See 20260101120000-abcdefg for the plan'],
    ['GUID', 'Account record 3f2504e0-4f89-11d3-9a0c-0305e82c3301'],
    ['commit hash', 'Fixed in commit 9fceb02d0ae598e95dc970b74767f19372d61af8'],
    ['version', 'Upgrade the plan to version 3.1.17'],
    ['port', 'Service on host:8080 for the account page'],
    ['epoch ms', 'Created 1700000000000'],
    ['short account number', 'account 12345 is a test fixture'],
    ['SIN-shaped but fails Luhn', `Order ${badLuhn(FAKE_SIN)} parts`],
    ['card-shaped but fails Luhn', `Ref ${badLuhn(FAKE_CARD)}`],
    ['nine digits starting with 0', `Code ${'0' + FAKE_SIN.slice(1)}`],
    ['phone number', 'Phone 555-555-0100 about the account'],
    ['amount', 'Contribute $25,000 to the plan by March'],
    ['year after keyword', 'Plan for 2027 and beyond'],
  ];
  test.each(cases)('%s', (_label, text) => {
    expect(findIdentifiers(text)).toEqual([]);
  });
});

describe('masking', () => {
  test('maskValue keeps shape and hides digits', () => {
    expect(maskValue(FAKE_SIN_SPACED)).toBe('### ### ###');
    expect(maskValue(FAKE_POLICY)).toBe('A*#######');
  });

  test('refusal message never contains the value', () => {
    for (const v of [FAKE_SIN, FAKE_SIN_SPACED, FAKE_CARD, FAKE_CARD_GROUPED, FAKE_ACCOUNT, FAKE_POLICY]) {
      const msg = identifierRefusal('notes', `account ${v}`);
      expect(msg).not.toBeNull();
      expect(msg).not.toContain(v);
      expect(msg!.replace(/\D/g, '')).toBe('');
      expect(msg).toMatch(/reference the record instead/);
    }
  });

  test('clean text gives no refusal', () => {
    expect(identifierRefusal('task', 'Review the plan with Jane')).toBeNull();
  });
});

describe('TasksService refuses before touching SiYuan', () => {
  const untouchable = new Proxy(
    {},
    {
      get() {
        throw new Error('SiYuan was called; the guard should have refused first');
      },
    }
  );
  const service = new TasksService({ av: untouchable } as any, { avID: 'x', viewID: 'y' } as any);
  const ROW = '20260101120000-abcdefg';
  const base = { id: 'test-task', scope: 'General', source: 'Chat', topic: 'Admin', who: 'Claude' };

  async function statusOf(p: Promise<unknown>): Promise<{ status: number; message: string }> {
    try {
      await p;
    } catch (e: any) {
      return { status: e.status, message: e.message };
    }
    throw new Error('expected a refusal');
  }

  test.each([
    ['task', { ...base, task: `Look up ${FAKE_SIN_SPACED}` }],
    ['notes', { ...base, task: 'Clean task', notes: `account ${FAKE_ACCOUNT}` }],
    ['nextAction', { ...base, task: 'Clean task', nextAction: `charge ${FAKE_CARD_GROUPED}` }],
    ['waitingOn', { ...base, task: 'Clean task', waitingOn: `policy ${FAKE_POLICY}` }],
  ])('add refuses %s', async (field, body) => {
    const r = await statusOf(service.add(body));
    expect(r.status).toBe(400);
    expect(r.message).toContain(`"${field}"`);
    expect(r.message).not.toMatch(/\d{5}/);
  });

  test.each([
    ['text', { text: `card ${FAKE_CARD}` }],
    ['notes', { notes: `Member ${FAKE_ACCOUNT}` }],
    ['nextAction', { nextAction: `Send ${FAKE_SIN} to them` }],
  ])('update refuses %s', async (field, changes) => {
    const r = await statusOf(service.update({ row: ROW, changes }));
    expect(r.status).toBe(400);
    expect(r.message).toContain(`"${field}"`);
  });

  test('clean add gets past the guard (reaches SiYuan)', async () => {
    const r = await statusOf(service.add({ ...base, task: 'Email jane.doe@example.com about the plan' }));
    expect(r.message).toMatch(/SiYuan was called/);
  });
});
