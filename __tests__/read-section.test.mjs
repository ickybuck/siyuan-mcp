// get_document_content: one section, and databases/embeds left out. Needs no SiYuan: a stand-in
// HTTP server on 127.0.0.1 serves invented pages. Run `npm run build`, then
// `node __tests__/read-section.test.mjs`.
//
// The stand-in's export does what a 3.9.0 kernel does: front matter and the title as an H1 unless
// yfm / addTitle are false, databases and embeds expanded, and every referenced block's content
// appended as a footnote. getChildBlocks returns each block's own markdown, nothing expanded.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

const { createSiyuanTools } = await import('../dist/src/index.js');
const { GetDocumentContentHandler, UpdateDocumentHandler } = await import(
  '../dist/mcp-server/handlers/document.js'
);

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

// A page with many references and nothing else embedded.
const referenced = new Map(
  Array.from({ length: 40 }, (_, i) => [nextId(), `REFERENCED BODY ${i}. ${'water '.repeat(2500)}`])
);
const refBlocks = [h(1, 'Index'), h(2, 'Links')].concat(
  [...referenced.keys()].map((id, i) => p(`See ((${id} "note ${i}")) for more.`))
);
// A block link counts as a reference in the export; a reference to the page itself does not.
const linked = nextId();
referenced.set(linked, 'REFERENCED BODY behind a link.');
refBlocks.push(p(`A [link](siyuan://blocks/${linked}) and ((${refBlocks[0].id} "the top")).`));

// A container where an earlier line ends exactly like the embed that follows it.
const lookalike = `{{select * from blocks where id='${TARGET}'}}`;
const trickEmbed = embed(`select * from blocks where id='${TARGET}'`, 'EMBEDDED PAGE BODY');
const trick = quote([p(`Type ${lookalike}`), code(lookalike), trickEmbed]);

// Containers where the embed's own markdown is the only thing that may be replaced.
const statement = `select * from blocks where id='${TARGET}'`;
const closedEmbed = embed(statement, 'EMBEDDED PAGE BODY');
const closed = quote([p('{{name}} is a field'), p('Kept after.'), closedEmbed]);
const openEmbed = embed(statement, 'EMBEDDED PAGE BODY');
const unclosed = quote([p('{{ opens a template'), p('Kept between.'), openEmbed]);
const firstEqual = embed(statement, 'EMBEDDED PAGE BODY');
const secondEqual = embed(statement, 'EMBEDDED PAGE BODY');
const equals = quote([firstEqual, p('Between the two.'), secondEqual]);
const unfoundEmbed = embed(statement, 'EMBEDDED PAGE BODY');
const unfound = quote([p('{{name}} stays'), unfoundEmbed]);
// The container writes its embed differently from the embed block itself.
unfound.markdown = `> {{name}} stays\n> \n> {{ ${statement} }}`;

const BIG = '20990101000000-bigpage';
const PLAIN = '20990101000000-plainpg';
const REFS = '20990101000000-refspag';
const TRICK = '20990101000000-trickpg';
const WRITE = '20990101000000-writepg';
const plainBlocks = [h(1, 'Only'), p('Nothing embedded here.')];
const pages = new Map([
  [
    BIG,
    [garden, intro, rules, rulesText, rulesMail, rulesMailText, fenced, log, logMail, db, page,
      inQuote, appendix, ...long, twin1, p('first'), twin2, p('second'), headingQuote],
  ],
  [PLAIN, plainBlocks],
  [REFS, refBlocks],
  [TRICK, [trick]],
  ...[closed, unclosed, equals, unfound].map((block, i) => [`20990101000000-splice${i}`, [block]]),
  [WRITE, [p('Old text.')]],
]);
// The big page's title has the same text as its first heading.
const titles = new Map([[BIG, 'Garden']]);
const titleOf = (id) => titles.get(id) ?? 'Invented';

const expand = (block) => {
  if (block.expanded) return block.expanded;
  if (block.children) return block.wrap(block.children.map(expand));
  return block.markdown;
};
const level = (b) => Number(b.subType?.slice(1));

function sectionOf(blocks, at) {
  let end = at + 1;
  while (end < blocks.length && !(blocks[end].type === 'h' && level(blocks[end]) <= level(blocks[at]))) end++;
  return blocks.slice(at, end);
}

/** The blocks a block ID stands for, and the page it is on. A heading brings its section. */
function locate(id, blocks, root) {
  for (const [at, block] of blocks.entries()) {
    if (block.id === id) return { root, blocks: block.type === 'h' ? sectionOf(blocks, at) : [block] };
    const inner = block.children && locate(id, block.children, root);
    if (inner) return inner;
  }
}

function lookup(id) {
  if (pages.has(id)) return { root: id, blocks: pages.get(id) };
  for (const [root, blocks] of pages) {
    const found = locate(id, blocks, root);
    if (found) return found;
  }
}

/** What the kernel's export would give. */
function exportOf(id, { yfm = true, addTitle = true } = {}) {
  const found = lookup(id);
  if (!found) return '';
  const notes = [];
  const text = found.blocks
    .map(expand)
    .join('\n\n')
    .replace(/\(\(([\w-]+) "([^"]*)"\)\)/g, (all, ref, anchor) => {
      if (!referenced.has(ref)) return all;
      notes.push(`[^${notes.length + 1}]: ${referenced.get(ref)}`);
      return `${anchor}[^${notes.length}]`;
    })
    .replace(/\[([^\]]*)\]\(siyuan:\/\/blocks\/([\w-]+)\)/g, (all, anchor, ref) => {
      if (!referenced.has(ref)) return all;
      notes.push(`[^${notes.length + 1}]: ${referenced.get(ref)}`);
      return `${anchor}[^${notes.length}]`;
    });
  return (
    (yfm ? `---\ntitle: ${titleOf(found.root)}\n---\n\n` : '') +
    (addTitle ? `# ${titleOf(found.root)}\n\n` : '') +
    [text, ...notes].join('\n\n') +
    '\n'
  );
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
      let answer = 0;
      if (req.url === '/api/export/exportMdContent') data = { content: exportOf(body.id, body) };
      else if (req.url === '/api/block/getChildBlocks') {
        const block = find(body.id, all);
        const children =
          pages.get(body.id) ??
          (block?.type === 'h' ? lookup(body.id).blocks.slice(1) : (block?.children ?? []));
        data = children.map(({ id, type, subType, content, markdown }) => ({ id, type, subType, content, markdown }));
      } else if (req.url === '/api/block/getBlockInfo') {
        const found = lookup(body.id);
        if (found) data = { rootID: found.root, rootTitle: titleOf(found.root) };
        else answer = -1;
      } else if (req.url === '/api/av/renderAttributeView') data = { view: { rows: [], rowCount: rows } };
      else if (req.url === '/api/block/appendBlock') {
        const added = p(body.data);
        pages.get(body.parentID).push(added);
        data = [{ doOperations: [{ id: added.id, action: 'insert' }] }];
      } else if (req.url === '/api/block/deleteBlock') {
        for (const blocks of pages.values()) {
          const at = blocks.findIndex((b) => b.id === body.id);
          if (at >= 0) blocks.splice(at, 1);
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: answer, msg: answer ? 'block not found' : '', data }));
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

test('a page with nothing to leave out is its own blocks under its title, with no warning', async () => {
  assert.equal(await read({ document_id: PLAIN }), today('# Invented\n\n# Only\n\nNothing embedded here.'));
});

test('referenced blocks are not repeated; the reference stays and the top says how many', async () => {
  const answer = await read({ document_id: REFS });
  assert.doesNotMatch(answer, /REFERENCED BODY|\[\^\d/);
  assert.equal(body(answer), ['# Invented', ...refBlocks.map((b) => b.markdown)].join('\n\n'));
  assert.match(header(answer), /content of 41 referenced blocks/);
  assert.doesNotMatch(header(answer), /NOT the whole page/);
});

test('a section does not carry referenced content either', async () => {
  const answer = await read({ document_id: REFS, heading: 'Links' });
  assert.equal(body(answer), refBlocks.slice(1).map((b) => b.markdown).join('\n\n'));
  // The reference to the page's own title heading is outside this section, so it counts here.
  assert.match(header(answer), /content of 42 referenced blocks/);
});

test('include_embedded brings referenced content back, byte for byte as before', async () => {
  assert.equal(await read({ document_id: REFS, include_embedded: true }), today(exportOf(REFS)));
});

test('size on a page with many references', async (t) => {
  const full = (await read({ document_id: REFS, include_embedded: true })).length;
  const short = (await read({ document_id: REFS })).length;
  const section = (await read({ document_id: REFS, heading: 'Links' })).length;
  t.diagnostic(`references: whole ${full} chars, by default ${short} chars, section "Links" ${section} chars`);
  assert.ok(short < full / 20);
});

test('a section with include_embedded has no added title, and keeps a heading that equals it', async () => {
  const answer = await read({ document_id: BIG, heading: 'Garden', include_embedded: true });
  assert.ok(body(answer).startsWith('# Garden\n\nIntro line.'), body(answer).slice(0, 60));
  const rulesAnswer = await read({ document_id: BIG, heading: 'Rules', include_embedded: true });
  assert.ok(body(rulesAnswer).startsWith('## Rules\n\n'), body(rulesAnswer).slice(0, 60));
});

test('a section warns that writing it back replaces the whole note', async () => {
  for (const include_embedded of [false, true]) {
    const answer = await read({ document_id: BIG, heading: 'Rules', include_embedded });
    assert.match(header(answer), /update_document would replace the whole note with this section/);
  }
});

test('the left-out line replaces the embed itself, not an earlier line that ends like it', async () => {
  const text = body(await read({ document_id: TRICK }));
  assert.ok(text.includes(`> Type ${lookalike}\n`), text);
  assert.ok(text.includes(`> \`\`\`\n> ${lookalike}\n> \`\`\``), text);
  assert.match(text, /\n> \[embed left out: [^\n]*$/);
});

const spliced = async (i) =>
  body(await read({ document_id: `20990101000000-splice${i}` })).replace(/^# Invented\n\n/, '');
const mark = (block) =>
  `[embed left out: block ${block.id}, shows ${TARGET}; read it with get_document_content ${TARGET}]`;

test('an earlier closed {{ line in a container is kept and the embed is replaced', async () => {
  assert.equal(await spliced(0), `> {{name}} is a field\n> \n> Kept after.\n> \n> ${mark(closedEmbed)}`);
});

test('an earlier unclosed {{ line takes nothing with it', async () => {
  assert.equal(await spliced(1), `> {{ opens a template\n> \n> Kept between.\n> \n> ${mark(openEmbed)}`);
});

test('two equal embeds each get their own line, in order', async () => {
  assert.equal(await spliced(2), `> ${mark(firstEqual)}\n> \n> Between the two.\n> \n> ${mark(secondEqual)}`);
});

test('an embed that is not found leaves the container whole and is still named after it', async () => {
  assert.equal(await spliced(3), `${unfound.markdown}\n\n${mark(unfoundEmbed)}`);
});

test('a block ID as input: the block, a heading\'s section, or the left-out line', async () => {
  assert.equal(body(await read({ document_id: rulesText.id })), 'Water early.');
  assert.match(body(await read({ document_id: rules.id })), /^## Rules\n\nWater early\./);
  assert.match(body(await read({ document_id: db.id })), /^\[database left out: block [\w-]+, av_id/);
  assert.match(body(await read({ document_id: inQuote.id })), /^> Quoted before\.\n> \n> \[database left out/);
});

test('an ID that is no block, such as a database ID, is an error that says what to call', async () => {
  await assert.rejects(read({ document_id: db.avId }), /render_database/);
});

const write = (content) =>
  new UpdateDocumentHandler().safeExecute({ document_id: WRITE, content }, context);

test('update_document refuses text holding a left-out line, before writing anything', async () => {
  const shortened = body(await read({ document_id: BIG }));
  calls.length = 0;
  for (const text of [shortened, '> [embed left out: block 20990101000000-abcdefg, a query; x]']) {
    await assert.rejects(write(text), /left-out line.*get_child_blocks.*update_block/s);
  }
  assert.deepEqual(calls, []);
});

test('a note that quotes such a line in a code block can still be written', async () => {
  const line = '[database left out: block 20990101000000-abcdefg, av_id x; read it with render_database]';
  const result = await write(`How it looks:\n\n\`\`\`\n${line}\n\`\`\`\n\nAnd inline: \`${line}\``);
  assert.equal(result.success, true);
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
