/**
 * Unit tests for cell-value normalisation and the set_database_cells write path. No SiYuan instance
 * is needed: SiyuanAvApi is given a stub client that keeps an invented database in memory and
 * applies batch writes to it the way the kernel stores them, so the read-back sees what was "stored".
 *
 * Build first (`npm run build`): like the other tests, these import from dist/.
 * Run just these with: npm test -- __tests__/cell-values.test.ts
 *
 * The bug these pin down: a text-like cell given an object (for example {type, content}) was turned
 * into the literal string "[object Object]" and the call still reported success.
 */

import { normalizeValue as normalizeValueTyped, SiyuanAvApi } from '../dist/src/api/av.js';

// Called through `any` so this file also compiles against a build without the third `where`
// argument: run on the old code, these tests then report the bug as failures, not a compile error.
const normalizeValue = normalizeValueTyped as (keyType: any, value: any, where?: string) => any;

const AV = '20990101000000-avtest1';
const ROW = '20990101000000-row0001';
const KEYS: Array<{ id: string; type: string }> = [
  { id: 'k-title', type: 'block' },
  { id: 'k-text', type: 'text' },
  { id: 'k-url', type: 'url' },
  { id: 'k-email', type: 'email' },
  { id: 'k-phone', type: 'phone' },
  { id: 'k-num', type: 'number' },
  { id: 'k-sel', type: 'select' },
  { id: 'k-rel', type: 'relation' },
  { id: 'k-check', type: 'checkbox' },
];

/**
 * In-memory stand-in for the kernel. `mangle` lets a test make the "kernel" store something other
 * than what was sent, to prove the read-back notices.
 */
function stubClient(mangle?: (value: any) => any, options: { failReadsAfterWrite?: boolean } = {}) {
  let written = false;
  const stored = new Map<string, any>(); // `${keyID}|${itemID}` -> value struct
  const requests: Array<{ path: string; body: any }> = [];
  const client = {
    async request(path: string, body: any) {
      requests.push({ path, body });
      if (path === '/api/av/getAttributeView') {
        if (options.failReadsAfterWrite && written) return { code: -1, msg: 'stub: read failed', data: null };
        return {
          code: 0,
          msg: '',
          data: {
            av: {
              id: AV,
              keyValues: KEYS.map((k) => ({
                key: { id: k.id, type: k.type, name: k.id },
                values: [...stored.entries()]
                  .filter(([key]) => key.startsWith(k.id + '|'))
                  .map(([key, v]) => ({ keyID: k.id, blockID: key.split('|')[1], ...v })),
              })),
            },
          },
        };
      }
      if (path === '/api/av/batchSetAttributeViewBlockAttrs') {
        written = true;
        for (const v of body.values) {
          const { keyID: _k, ...rest } = v.value;
          stored.set(`${v.keyID}|${v.itemID}`, mangle ? mangle(rest) : rest);
        }
        return { code: 0, msg: '', data: null };
      }
      throw new Error(`stub: unexpected request ${path}`);
    },
  };
  return { client, stored, requests };
}

const writes = (requests: Array<{ path: string }>) =>
  requests.filter((r) => r.path === '/api/av/batchSetAttributeViewBlockAttrs').length;

describe('normalizeValue: text-like cells', () => {
  const textLike: Array<[string, string]> = [
    ['text', 'text'],
    ['block', 'block'],
    ['template', 'template'],
    ['url', 'url'],
    ['email', 'email'],
    ['phone', 'phone'],
  ];

  test.each(textLike)('%s: plain string is stored as is', (type, key) => {
    expect(normalizeValue(type as any, 'hello')).toEqual({ [key]: { content: 'hello' } });
  });

  test.each(textLike)('%s: {type, content} stores the content, never "[object Object]"', (type, key) => {
    const out = normalizeValue(type as any, { type: 'text', content: 'hello' });
    expect(out).toEqual({ [key]: { content: 'hello' } });
    expect(JSON.stringify(out)).not.toContain('[object Object]');
  });

  test.each(textLike)('%s: {content} stores the content', (type, key) => {
    expect(normalizeValue(type as any, { content: 'hello' })).toEqual({ [key]: { content: 'hello' } });
  });

  test.each(textLike)('%s: any other object is refused', (type) => {
    expect(() => normalizeValue(type as any, { foo: 'bar' })).toThrow(/object/i);
    expect(() => normalizeValue(type as any, { content: { nested: true } })).toThrow(/object/i);
    expect(() => normalizeValue(type as any, ['a', 'b'])).toThrow(/array/i);
  });

  test('the error names the field and the cell type when the caller says where', () => {
    expect(() => normalizeValue('text', { foo: 1 }, 'field "k-text"')).toThrow(/field "k-text".*text/);
  });

  test('null, undefined and "" still clear; numbers and booleans still become text', () => {
    expect(normalizeValue('text', null)).toEqual({ text: { content: '' } });
    expect(normalizeValue('text', undefined)).toEqual({ text: { content: '' } });
    expect(normalizeValue('text', '')).toEqual({ text: { content: '' } });
    expect(normalizeValue('text', 42)).toEqual({ text: { content: '42' } });
    expect(normalizeValue('text', true)).toEqual({ text: { content: 'true' } });
  });

  test('verbose Value structs still pass through, but not with an object as text content', () => {
    expect(normalizeValue('text', { text: { content: 'hi' } })).toEqual({ text: { content: 'hi' } });
    expect(() => normalizeValue('text', { text: { content: { type: 'text' } } })).toThrow(/object/i);
  });
});

describe('normalizeValue: other cell types refuse objects instead of storing garbage', () => {
  test('number', () => {
    expect(normalizeValue('number', 42)).toEqual({ number: { content: 42, isNotEmpty: true } });
    expect(normalizeValue('number', '7')).toEqual({ number: { content: 7, isNotEmpty: true } });
    expect(() => normalizeValue('number', { content: 'x' })).toThrow(/number/i);
    expect(() => normalizeValue('number', 'not a number')).toThrow(/number/i);
  });

  test('select / mSelect', () => {
    expect(normalizeValue('select', { content: 'Done', color: '2' })).toEqual({
      mSelect: [{ content: 'Done', color: '2' }],
    });
    expect(() => normalizeValue('select', { foo: 'bar' })).toThrow(/object/i);
    expect(() => normalizeValue('mSelect', [{ content: { x: 1 } }])).toThrow(/object/i);
  });

  test('relation: row IDs, as one string or an array, are accepted', () => {
    expect(normalizeValue('relation', ['20990101000000-aaaaaaa'])).toEqual({
      relation: { blockIDs: ['20990101000000-aaaaaaa'] },
    });
    expect(normalizeValue('relation', '20990101000000-bbbbbbb')).toEqual({
      relation: { blockIDs: ['20990101000000-bbbbbbb'] },
    });
    expect(normalizeValue('relation', [])).toEqual({ relation: { blockIDs: [] } });
    expect(normalizeValue('relation', null)).toEqual({ relation: { blockIDs: [] } });
  });

  test('relation: an object in the array is refused', () => {
    expect(() => normalizeValue('relation', ['20990101000000-aaaaaaa', { id: 'x' }])).toThrow(/object/i);
    expect(() => normalizeValue('relation', [{ type: 'text', content: '20990101000000-aaaaaaa' }])).toThrow(
      /object/i
    );
  });

  test('relation: a plain name or empty string is refused, not stored as a target', () => {
    expect(() => normalizeValue('relation', 'Alex Example')).toThrow(/relation.*row ID/i);
    expect(() => normalizeValue('relation', ['Alex Example'])).toThrow(/Alex Example/);
    expect(() => normalizeValue('relation', ['20990101000000-aaaaaaa', ''])).toThrow(/relation/i);
  });

  test('relation: the verbose form is checked too', () => {
    expect(() => normalizeValue('relation', { relation: { blockIDs: ['Alex Example'] } })).toThrow(
      /row IDs/
    );
    expect(normalizeValue('relation', { relation: { blockIDs: ['20990101000000-aaaaaaa'] } })).toEqual({
      relation: { blockIDs: ['20990101000000-aaaaaaa'] },
    });
  });

  test('checkbox', () => {
    expect(normalizeValue('checkbox', true)).toEqual({ checkbox: { checked: true } });
    expect(() => normalizeValue('checkbox', { checked: false })).toThrow(/checkbox/i);
  });
});

describe('batchSetCells (set_database_cells)', () => {
  test('{type, content} on a text cell stores the content and reads back', async () => {
    const { client, stored } = stubClient();
    const api = new SiyuanAvApi(client as any);
    const r = await api.batchSetCells(AV, [
      { itemID: ROW, keyID: 'k-text', value: { type: 'text', content: 'invented note' } },
      { itemID: ROW, keyID: 'k-url', value: { content: 'https://example.com/x' } },
    ]);
    expect(r.updated).toBe(2);
    expect(stored.get(`k-text|${ROW}`)).toEqual({ text: { content: 'invented note' } });
    expect(stored.get(`k-url|${ROW}`)).toEqual({ url: { content: 'https://example.com/x' } });
  });

  test('an unusable object is refused before anything is written, naming the field', async () => {
    const { client, requests } = stubClient();
    const api = new SiyuanAvApi(client as any);
    await expect(
      api.batchSetCells(
        AV,
        [
          { itemID: ROW, keyID: 'k-text', value: 'fine' },
          { itemID: ROW, keyID: 'k-email', value: { address: 'someone@example.com' } },
        ],
        { chunkSize: 1 }
      )
    ).rejects.toThrow(/k-email.*email/);
    expect(writes(requests)).toBe(0);
  });

  test('a text cell that reads back different from what was sent fails loudly', async () => {
    const { client } = stubClient((v) => (v.text ? { text: { content: '[object Object]' } } : v));
    const api = new SiyuanAvApi(client as any);
    await expect(
      api.batchSetCells(AV, [{ itemID: ROW, keyID: 'k-text', value: 'invented note' }])
    ).rejects.toThrow(/k-text/);
  });
});

describe('batchSetCells: relation cells', () => {
  const T1 = '20990101000000-tgt0001';
  const T2 = '20990101000000-tgt0002';

  test('valid row IDs are stored and read back', async () => {
    const { client, stored } = stubClient();
    const api = new SiyuanAvApi(client as any);
    await api.batchSetCells(AV, [{ itemID: ROW, keyID: 'k-rel', value: [T1, T2] }]);
    expect(stored.get(`k-rel|${ROW}`)).toEqual({ relation: { blockIDs: [T1, T2] } });
  });

  test('an object or a name in a relation is refused before anything is written', async () => {
    for (const value of [[T1, { id: T2 }], 'Alex Example', [T1, 'Alex Example']]) {
      const { client, requests } = stubClient();
      const api = new SiyuanAvApi(client as any);
      await expect(api.batchSetCells(AV, [{ itemID: ROW, keyID: 'k-rel', value }])).rejects.toThrow(
        /k-rel.*relation/
      );
      expect(writes(requests)).toBe(0);
    }
  });

  test('a relation that reads back with different IDs fails loudly', async () => {
    const { client } = stubClient((v) => (v.relation ? { relation: { blockIDs: ['[object Object]'] } } : v));
    const api = new SiyuanAvApi(client as any);
    await expect(api.batchSetCells(AV, [{ itemID: ROW, keyID: 'k-rel', value: [T1] }])).rejects.toThrow(
      /k-rel.*relation/
    );
  });
});

describe('batchSetCells: read-back that cannot read', () => {
  test('says the write could not be confirmed, not that it failed', async () => {
    const { client, stored } = stubClient(undefined, { failReadsAfterWrite: true });
    const api = new SiyuanAvApi(client as any);
    const p = api.batchSetCells(AV, [{ itemID: ROW, keyID: 'k-text', value: 'invented note' }]);
    await expect(p).rejects.toThrow(/could not be read back to confirm/);
    await expect(p).rejects.not.toThrow(/holding something other/);
    expect(stored.get(`k-text|${ROW}`)).toEqual({ text: { content: 'invented note' } });
  });
});

describe('setAttributeViewBlockAttr (set_database_cell)', () => {
  test('refuses an unusable object before writing', async () => {
    const { client, requests } = stubClient();
    const api = new SiyuanAvApi(client as any);
    await expect(api.setAttributeViewBlockAttr(AV, 'k-text', ROW, { foo: 1 })).rejects.toThrow(
      /k-text.*text/
    );
    expect(requests.some((r) => r.path === '/api/av/setAttributeViewBlockAttr')).toBe(false);
  });
});

describe('appendDetachedRowsWithValues (add_database_rows_with_values)', () => {
  test('refuses an unusable object before writing, naming row and field', async () => {
    const { client, requests } = stubClient();
    const api = new SiyuanAvApi(client as any);
    await expect(
      api.appendDetachedRowsWithValues(AV, [
        { 'k-title': 'Invented row', 'k-phone': { digits: '555' } as any },
      ])
    ).rejects.toThrow(/row 1.*k-phone|k-phone.*row 1/);
    expect(
      requests.some((r) => r.path === '/api/av/appendAttributeViewDetachedBlocksWithValues')
    ).toBe(false);
  });
});
