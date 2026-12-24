// get_document_content: one section, and databases/embeds left out. Needs no SiYuan: a stand-in
// HTTP server on 127.0.0.1 serves invented pages. Run `npm run build`, then
// `node __tests__/read-section.test.mjs`.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

const { createSiyuanTools } = await import('../dist/src/index.js');
const { GetDocumentContentHandler } = await import('../dist/mcp-server/handlers/document.js');

let n = 0;
const nextId = () => `20990101000000-${String(++n).padStart(7, '0')}`;

const rows = 1000;
const table = ['| Item | Note |', '| --- | --- |']
  .concat(Array.from({ length: rows }, (_, i) => `| seed ${i} | ${'soil '.repeat(10)}|`))
  .join('\n');

const h = (level, text) => ({
  id: nextId(),
  type: 'h',
  subType: `h${level}`,
  content: text,
  markdown: `${'#'.repeat(level)} ${text}`,
});
const p = (text) => ({ id: nextId(), type: 'p', content: text, markdown: text });
const code = (text) => ({ id: nextId(), type: 'c', content: text, markdown: `\`\`\`\n${text}\n\`\`\`` });
const av = () => {
  const avId = nextId();
  return {
    id: nextId(),
    type: 'av',
    content: '',
    markdown: `<div data-type="NodeAttributeView" data-av-id="${avId}" data-av-type="table"></div>`,
    avId,
    expanded: table,
  };
};
const embed = (statement, expanded) => ({
  id: nextId(),
  type: 'query_embed',
  content: statement,
  markdown: `{{${statement}}}`,
  expanded,
});
const container = (type, children, wrap) => ({
  id: nextId(),
  type,
  content: '',
  markdown: wrap(children.map((c) => c.markdown)),
  children,
  wrap,
});
const quote = (children) =>
  container('b', children, (parts) =>
    parts
      .join('\n\n')
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
  );

const TARGET = '20990101000000-target1';

// The big page.
const garden = h(1, 'Garden');
const intro = p('Intro line.');
const rules = h(2, 'Rules');
const rulesText = p('Water early.');
const rulesMail = h(3, 'Mail');
const rulesMailText = p('Answer on Fridays.');
const fenced = code('# Not a heading\n{{select * from blocks}}');
const log = h(2, 'Log');
const logMail = h(3, 'Mail');
const db = av();
const page = embed(`select * from blocks where id='${TARGET}'`, 'EMBEDDED PAGE BODY\n'.repeat(50).trim());
const nested = av();
const inQuote = quote([p('Quoted before.'), nested, p('Quoted after.')]);
const appendix = h(1, 'Appendix');
const long = Array.from({ length: 3000 }, (_, i) => p(`Entry ${i}.`));
const twin1 = h(2, 'Twin');
const twin2 = h(2, 'Twin');
const quotedHeading = h(3, 'Inside a quote');
const headingQuote = quote([quotedHeading, p('Quoted section text.')]);

const BIG = '20990101000000-bigpage';
const PLAIN = '20990101000000-plainpg';
const plainBlocks = [h(1, 'Only'), p('Nothing embedded here.')];
const pages = new Map([
  [
    BIG,
    [garden, intro, rules, rulesText, rulesMail, rulesMailText, fenced, log, logMail, db, page,
      inQuote, appendix, ...long, twin1, p('first'), twin2, p('second'), headingQuote],
  ],
  [PLAIN, plainBlocks],
]);

const expand = (block) => {
  if (block.expanded) return block.expanded;
  if (block.children) return block.wrap(block.children.map(expand));
  return block.markdown;
};
const FRONT = '---\ntitle: Invented\n---\n\n';

/** What the kernel's export would give: everything expanded; a heading brings its children. */
function exportOf(id) {
  if (pages.has(id)) return FRONT + pages.get(id).map(expand).join('\n\n') + '\n';
  for (const blocks of pages.values()) {
    const at = blocks.findIndex((b) => b.id === id);
    if (at < 0) continue;
    const level = (b) => Number(b.subType?.slice(1));
    let end = at + 1;
    while (end < blocks.length && !(blocks[end].type === 'h' && level(blocks[end]) <= level(blocks[at]))) end++;
    return FRONT + blocks.slice(at, end).map(expand).join('\n\n') + '\n';
  }
  return '';
}

function find(id, blocks) {
  for (const block of blocks) {
    if (block.id === id) return block;
    const inner = block.children && find(id, block.children);
    if (inner) return inner;
  }
}

const calls = [];
let server;
let context;

before(async () => {
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      const body = JSON.parse(text || '{}');
      calls.push(req.url);
      const all = [...pages.values()].flat();
      let data = null;
      if (req.url === '/api/export/exportMdContent') data = { content: exportOf(body.id) };
      else if (req.url === '/api/block/getChildBlocks') {
        const children = pages.get(body.id) ?? find(body.id, all)?.children ?? [];
        data = children.map(({ id, type, subType, content, markdown }) => ({ id, type, subType, content, markdown }));
      } else if (req.url === '/api/block/getBlockInfo') data = { rootID: pages.has(body.id) ? body.id : BIG };
      else if (req.url === '/api/av/renderAttributeView') data = { view: { rows: [], rowCount: rows } };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, msg: '', data }));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const siyuan = createSiyuanTools(`http://127.0.0.1:${server.address().port}`, 'invented');
  context = { siyuan, config: {}, logger: { debug() {}, info() {}, warn() {}, error() {} } };
});

after(() => server.close());

const read = (args) => new GetDocumentContentHandler().safeExecute(args, context);
const body = (answer) => answer.slice(answer.indexOf('--- End Info ---\n\n') + 18);
const header = (answer) => answer.slice(0, answer.indexOf('--- End Info ---'));
const today = (content) => `--- Document Info ---\nTotal Lines: ${content.split('\n').length}\n--- End Info ---\n\n${content}`;

test('a page with nothing embedded answers exactly as before', async () => {
  assert.equal(await read({ document_id: PLAIN }), today(exportOf(PLAIN)));
});

test('include_embedded brings databases and embeds back, byte for byte as before', async () => {
  assert.equal(await read({ document_id: BIG, include_embedded: true }), today(exportOf(BIG)));
});

test('include_embedded pages exactly as before', async () => {
  const lines = exportOf(BIG).split('\n');
  const answer = await read({ document_id: BIG, include_embedded: true, offset: 5, limit: 10 });
  assert.equal(
    answer,
    `--- Document Info ---\nTotal Lines: ${lines.length}\nCurrent Range: 5-14 (showing 10 lines)\n--- End Info ---\n\n` +
      lines.slice(5, 15).join('\n')
  );
});

test('by default databases and embeds are one line each, and the top says so', async () => {
  const answer = await read({ document_id: BIG });
  assert.match(header(answer), /NOT the whole page/);
  assert.match(header(answer), /2 databases and 1 embed/);
  assert.doesNotMatch(answer, /seed 1 |EMBEDDED PAGE BODY|NodeAttributeView/);
  const marks = body(answer).split('\n').filter((line) => line.includes('left out'));
  assert.equal(marks.length, 3);
  for (const block of [db, nested]) {
    const mark = marks.find((line) => line.includes(block.id));
    assert.match(mark, new RegExp(`${block.avId}.*${rows} rows.*render_database`));
  }
  assert.match(marks.find((line) => line.includes(page.id)), new RegExp(`${TARGET}.*get_document_content`));
  assert.match(body(answer), /> Quoted before\.\n> \n> \[database left out[^\n]*\n> \n> Quoted after\./);
  assert.match(body(answer), /# Not a heading\n\{\{select \* from blocks\}\}/);
  assert.match(body(answer), /Entry 2999\./);
});

test('before and after size', async (t) => {
  const full = (await read({ document_id: BIG, include_embedded: true })).length;
  const short = (await read({ document_id: BIG })).length;
  const section = (await read({ document_id: BIG, heading: 'Log' })).length;
  t.diagnostic(`whole ${full} chars, left out ${short} chars, section "Log" ${section} chars`);
  assert.ok(short < full / 2);
  assert.ok(section < 1500);
});

test('heading returns that section only, down to the next one of the same or a higher level', async () => {
  const answer = await read({ document_id: BIG, heading: 'Rules' });
  assert.equal(body(answer), [rules, rulesText, rulesMail, rulesMailText, fenced].map((b) => b.markdown).join('\n\n'));
  assert.match(header(answer), /Section: Garden › Rules .*not the whole page/);
});

test('a path picks between two headings with the same text', async () => {
  const answer = await read({ document_id: BIG, heading: 'Rules › Mail' });
  assert.equal(body(answer), [rulesMail, rulesMailText, fenced].map((b) => b.markdown).join('\n\n'));
});

test('a repeated heading is an error that says how to pick one', async () => {
  await assert.rejects(read({ document_id: BIG, heading: 'Mail' }), (error) => {
    assert.match(error.message, /matches 2 headings/);
    assert.match(error.message, /Garden › Rules › Mail/);
    assert.match(error.message, /Garden › Log › Mail/);
    assert.ok(error.message.includes(logMail.id));
    return true;
  });
});

test('two headings with the same path are told apart by id', async () => {
  await assert.rejects(read({ document_id: BIG, heading: 'Appendix › Twin' }), /matches 2 headings/);
  const answer = await read({ document_id: BIG, heading: twin2.id });
  assert.match(body(answer), /^## Twin\n\nsecond/);
});

test('no match lists the headings and never returns the page', async () => {
  await assert.rejects(read({ document_id: BIG, heading: 'Not a heading' }), (error) => {
    assert.match(error.message, /No heading "Not a heading"/);
    assert.match(error.message, /Garden › Log/);
    assert.ok(error.message.length < 3000);
    return true;
  });
  await assert.rejects(read({ document_id: BIG, heading: '  ' }), /heading/);
});

test('a heading inside a container is found', async () => {
  const answer = await read({ document_id: BIG, heading: 'Inside a quote' });
  assert.equal(body(answer), '### Inside a quote\n\nQuoted section text.');
});

test('a section keeps its own left-out lines and count', async () => {
  const answer = await read({ document_id: BIG, heading: 'Log' });
  assert.match(header(answer), /2 databases and 1 embed/);
  assert.equal(body(answer).split('\n').filter((line) => line.includes('left out')).length, 3);
});

test('heading with include_embedded returns the section with its tables', async () => {
  const answer = await read({ document_id: BIG, heading: 'Log', include_embedded: true });
  assert.match(answer, /seed 999 /);
  assert.match(answer, /EMBEDDED PAGE BODY/);
  assert.doesNotMatch(body(answer), /^---|## Rules|# Appendix/m);
  assert.doesNotMatch(header(answer), /left out/i);
});

test('offset and limit work on a section', async () => {
  const answer = await read({ document_id: BIG, heading: 'Appendix', offset: 2, limit: 3 });
  assert.equal(body(answer), 'Entry 0.\n\nEntry 1.');
  assert.match(header(answer), /Current Range: 2-4 \(showing 3 lines\)/);
  assert.match(header(answer), /Section: Appendix/);
});

test('a range past the end still says the answer is short', async () => {
  const answer = await read({ document_id: BIG, offset: 999999 });
  assert.match(answer, /Out of range/);
  assert.match(answer, /NOT the whole page/);
});
