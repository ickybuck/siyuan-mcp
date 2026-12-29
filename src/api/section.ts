/**
 * 读取笔记时默认只给它自己的内容：可只取一个标题下的章节；数据库、嵌入块各只留一行；
 * 被引用块的内容不带。
 *
 * 内核的 Markdown 导出会展开数据库的每一行、嵌入的整篇内容，并把每个被引用块的全文附成
 * 脚注，几万字的页面能变成几十万字。exportMdContent 的参数能改引用和嵌入的写法，但没有
 * 任何一个能去掉数据库或嵌入内容（3.9.0），展开之后又和手写内容无法区分。所以默认回答
 * 一律用 getChildBlocks 的逐块 Markdown 拼出来：那里数据库和嵌入块保持原样未展开，引用
 * 保持 ((id "文字"))，标题和代码块由块类型区分。include_embedded 时仍走原来的导出，一字
 * 不变。
 */

import { unescapeIalValue } from '../utils/entities.js';
import type { SiyuanClient } from './client.js';

export interface SectionReadOptions {
  /** 标题文字、用 › 连接的标题路径、或标题块 ID */
  heading?: string;
  /** 数据库行、嵌入内容、被引用内容按导出原样返回 */
  includeEmbedded?: boolean;
}

export interface SectionReadResult {
  content: string;
  /** 正文不是全部内容时，需要放在回答开头的说明 */
  notes: string[];
}

interface Node {
  id: string;
  type: string;
  subType?: string;
  content?: string;
  markdown?: string;
  children?: Node[];
}

interface Position {
  node: Node;
  siblings: Node[];
  index: number;
}

interface Heading extends Position {
  level: number;
  text: string;
  chain: string[];
}

const SEPARATOR = '›';
const NEVER_EXPANDED = new Set(['h', 'c', 'p', 't', 'm', 'av', 'query_embed']);
const EMBEDDED_MARK = /NodeAttributeView|\{\{/;
/** 容器块给子块每一行加的前缀：引述、列表缩进和记号、任务框 */
const PREFIX = String.raw`[\s>*+-]*(?:\d+\.\s+)?(?:\[[ xX]\]\s*)?`;
const HEADING_LINE = new RegExp(`^${PREFIX}#{1,6}\\s`, 'm');
const AV_LINE = new RegExp(`^(${PREFIX})<div data-type="NodeAttributeView"[^>]*></div>\\s*$`);
const PREFIX_ONLY = new RegExp(`^${PREFIX}$`);
const FENCE = new RegExp(`^${PREFIX}(\`{3,}(?=[^\`]*$)|~{3,})`);
const PLACEHOLDER = new RegExp(
  `^${PREFIX}(?:#{1,6}\\s+)?\\[(?:database|embed) left out: block \\d{14}-[0-9a-z]{7}[,;]`
);
/** 块引用和指向块的链接；导出时两者都会带上目标的内容 */
const BLOCK_REF = /(?:\(\((?=[^)]*["'])|\]\(siyuan:\/\/blocks\/)(\d{14}-[0-9a-z]{7})/g;
const ROOT_EMBED = /^\{\{\s*select\s+\*\s+from\s+blocks\s+where\s+id\s*=\s*'(\d{14}-[0-9a-z]{7})'\s*\}\}$/i;
const MAX_LISTED = 200;

const isOmitted = (node: Node) => node.type === 'av' || node.type === 'query_embed';
const levelOf = (node: Node) => Number(node.subType?.slice(1)) || 6;
const clean = (text: string) =>
  unescapeIalValue(text)
    // eslint-disable-next-line no-irregular-whitespace -- 有意匹配零宽字符
    .replace(/[​-‍﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export class SiyuanSectionApi {
  constructor(private client: SiyuanClient) {}

  async read(documentId: string, options: SectionReadOptions = {}): Promise<SectionReadResult> {
    const { heading, includeEmbedded = false } = options;

    if (heading === undefined) {
      if (includeEmbedded) return { content: await this.export(documentId), notes: [] };

      const { rootID, rootTitle } = await this.blockInfo(documentId);
      if (rootID === documentId) {
        const title = rootTitle ? [`# ${rootTitle}`] : [];
        return this.shorten(await this.load(documentId, false), [], title);
      }

      // document_id 也可以是某个块：标题块给它的章节，其他块给它自己
      const found = await this.find(await this.load(rootID, false), documentId);
      if (!found) throw new Error(`Block ${documentId} was not found in note ${rootID}.`);
      return this.shorten(found.node.type === 'h' ? sectionAt(found) : [found.node], []);
    }

    const found = pickHeading(await this.load(documentId, true), heading);
    const section =
      `Section: ${found.chain.join(` ${SEPARATOR} `)} (only this section, not the whole page; ` +
      `update_document would replace the whole note with this section)`;

    if (includeEmbedded) {
      // 标题块的导出默认带整篇文档的 YAML 头和标题行。用参数关掉，不在结果里删，这样和
      // 文档标题同名的真标题不会受影响。不认这两个参数的旧内核会忽略它们，YAML 头仍删掉。
      const content = await this.export(found.node.id, { yfm: false, addTitle: false });
      return { content: content.replace(/^---\n[\s\S]*?\n---\n\s*/, ''), notes: [section] };
    }
    return this.shorten(sectionAt(found), [section]);
  }

  private async blockInfo(id: string): Promise<{ rootID: string; rootTitle?: string }> {
    const response = await this.client.request<{ rootID: string; rootTitle?: string }>(
      '/api/block/getBlockInfo',
      { id }
    );
    if (response.code !== 0 || !response.data?.rootID) {
      throw new Error(
        `Cannot read ${id}: ${response.msg || 'no such block'}. get_document_content takes a note ` +
          `or block ID; for a database ID (av_id) use render_database.`
      );
    }
    return response.data;
  }

  private async export(id: string, options: Record<string, boolean> = {}): Promise<string> {
    const response = await this.client.request<{ content: string }>('/api/export/exportMdContent', {
      id,
      ...options,
    });
    return response.data.content;
  }

  private async load(id: string, withHeadings: boolean): Promise<Node[]> {
    const response = await this.client.request<Node[]>('/api/block/getChildBlocks', { id });
    if (response.code !== 0) {
      throw new Error(`Failed to get child blocks of ${id}: ${response.msg}`);
    }
    const nodes = response.data ?? [];
    for (const node of nodes) {
      const markdown = node.markdown ?? '';
      if (NEVER_EXPANDED.has(node.type)) continue;
      if (EMBEDDED_MARK.test(markdown) || (withHeadings && HEADING_LINE.test(markdown))) {
        node.children = await this.load(node.id, withHeadings);
      }
    }
    return nodes;
  }

  private async find(siblings: Node[], id: string): Promise<Position | undefined> {
    for (const [index, node] of siblings.entries()) {
      if (node.id === id) return { node, siblings, index };
    }
    for (const node of siblings) {
      if (NEVER_EXPANDED.has(node.type)) continue;
      const children = node.children ?? (await this.load(node.id, false));
      const found = await this.find(children, id);
      if (found) return found;
    }
    return undefined;
  }

  private async shorten(
    blocks: Node[],
    notes: string[],
    title: string[] = []
  ): Promise<SectionReadResult> {
    const parts: string[] = [...title];
    for (const block of blocks) {
      let markdown = (block.markdown ?? '').replace(/\n+$/, '');
      if (isOmitted(block)) {
        markdown = await this.placeholder(block);
      } else {
        const inner = omittedWithin(block);
        if (inner.length) {
          const lines: Omitted[] = [];
          for (const node of inner) {
            lines.push({
              type: node.type,
              markdown: (node.markdown ?? '').trim(),
              line: await this.placeholder(node),
            });
          }
          markdown = replaceInOrder(markdown, lines);
        }
      }
      if (markdown.trim()) parts.push(markdown);
    }
    const content = parts.join('\n\n');

    const references = referencedIDs(content);
    // 指向回答里自己的块：内容就在眼前，导出也不会另附
    for (const id of idsWithin(blocks)) references.delete(id);
    if (references.size) {
      notes.unshift(
        `Not repeated here: the content of ${references.size} referenced block` +
          `${references.size > 1 ? 's' : ''}. Each reference stays in the text as ((id "text")). ` +
          `include_embedded: true adds their content.`
      );
    }
    const { databases, embeds, total } = countOmitted(blocks);
    if (total) {
      const what = [
        databases && `${databases} database${databases > 1 ? 's' : ''}`,
        embeds && `${embeds} embed${embeds > 1 ? 's' : ''}`,
      ]
        .filter(Boolean)
        .join(' and ');
      notes.unshift(
        `Left out: ${what}, one [... left out] line each. This is NOT the whole page. ` +
          `Never write this text back with update_document. Pass include_embedded: true to get them.`
      );
    }
    return { content, notes };
  }

  private async placeholder(node: Node): Promise<string> {
    const markdown = (node.markdown ?? '').trim();

    if (node.type === 'query_embed') {
      const target = ROOT_EMBED.exec(markdown)?.[1];
      return target
        ? `[embed left out: block ${node.id}, shows ${target}; read it with get_document_content ${target}]`
        : `[embed left out: block ${node.id}, a query; see the query with get_block_kramdown ${node.id}]`;
    }

    const avID = /data-av-id="([^"]+)"/.exec(markdown)?.[1];
    if (!avID) return `[database left out: block ${node.id}; read it with get_block_kramdown]`;
    const rows = await this.rowCount(avID, node.id);
    return (
      `[database left out: block ${node.id}, av_id ${avID}` +
      `${rows === undefined ? '' : `, ${rows} rows`}; read it with render_database]`
    );
  }

  /** 行数只是顺带的信息，拿不到就不写，不能因此让整次读取失败 */
  private async rowCount(avID: string, blockID: string): Promise<number | undefined> {
    try {
      const response = await this.client.request<any>('/api/av/renderAttributeView', {
        id: avID,
        blockID,
        page: 1,
        pageSize: 1,
        createIfNotExist: false,
      });
      const view = response.data?.view;
      // 分组视图的行在各组里，顶层的 rowCount 不可信
      if (response.code !== 0 || view?.groups?.length) return undefined;
      return typeof view?.rowCount === 'number' ? view.rowCount : undefined;
    } catch {
      return undefined;
    }
  }
}

/** 标题块到下一个同级或更高级标题之前（同一个父块内） */
function sectionAt({ node, siblings, index }: Position): Node[] {
  let end = index + 1;
  while (end < siblings.length) {
    const next = siblings[end];
    if (next.type === 'h' && levelOf(next) <= levelOf(node)) break;
    end++;
  }
  return siblings.slice(index, end);
}

function idsWithin(nodes: Node[]): string[] {
  return nodes.flatMap((node) => [node.id, ...idsWithin(node.children ?? [])]);
}

function omittedWithin(node: Node): Node[] {
  return (node.children ?? []).flatMap((child) =>
    isOmitted(child) ? [child] : omittedWithin(child)
  );
}

function countOmitted(nodes: Node[]) {
  const all = nodes.flatMap((node) => (isOmitted(node) ? [node] : omittedWithin(node)));
  const databases = all.filter((node) => node.type === 'av').length;
  return { databases, embeds: all.length - databases, total: all.length };
}

/** 每一行是否属于围栏代码块（含围栏行本身） */
function fencedLines(lines: string[]): boolean[] {
  let open: string | undefined;
  return lines.map((line) => {
    const fence = FENCE.exec(line)?.[1];
    if (open) {
      if (fence && fence.startsWith(open) && line.trimEnd().endsWith(fence)) open = undefined;
      return true;
    }
    open = fence;
    return Boolean(fence);
  });
}

interface Omitted {
  type: string;
  /** 子块自己的 Markdown */
  markdown: string;
  /** 占位行 */
  line: string;
}

/**
 * 在容器块的 Markdown 里把数据库和嵌入子块换成占位行，按出现顺序对应，前缀保留，围栏
 * 代码里的同样文字不算。数据库认整行的 div；嵌入块只换与子块自己的 Markdown 逐行一致的
 * 那几行，别的 {{ 开头的行不动。找不到的不删任何内容，占位行接在后面。
 */
function replaceInOrder(markdown: string, omitted: Omitted[]): string {
  const lines = markdown.split('\n');
  const fenced = fencedLines(lines);
  const databases = omitted.filter((o) => o.type === 'av');
  const unfound: Omitted[] = [];
  let from = 0;

  for (const embed of omitted.filter((o) => o.type === 'query_embed')) {
    const wanted = embed.markdown.split('\n').map((line) => line.trimEnd());
    const prefixAt = (at: number, i: number) => {
      const line = lines[at + i]?.trimEnd();
      if (fenced[at + i] || line === undefined || !line.endsWith(wanted[i])) return undefined;
      const prefix = line.slice(0, line.length - wanted[i].length);
      return (i ? /^[\s>]*$/ : PREFIX_ONLY).test(prefix) ? prefix : undefined;
    };
    let at = from;
    while (at < lines.length && !wanted.every((_, i) => prefixAt(at, i) !== undefined)) at++;
    if (at >= lines.length) {
      unfound.push(embed);
      continue;
    }
    lines.splice(at, wanted.length, prefixAt(at, 0) + embed.line);
    fenced.splice(at, wanted.length, false);
    from = at + 1;
  }

  const out = lines.map((line, at) => {
    const database = fenced[at] ? null : AV_LINE.exec(line);
    return database && databases.length ? database[1] + databases.shift()!.line : line;
  });
  // 没对上的也要在回答里出现，不能悄悄少掉
  for (const rest of [...databases, ...unfound]) out.push('', rest.line);
  return out.join('\n');
}

/** 正文里（代码之外）引用了哪些块 */
function referencedIDs(markdown: string): Set<string> {
  const lines = markdown.split('\n');
  const fenced = fencedLines(lines);
  const ids = new Set<string>();
  lines.forEach((line, at) => {
    if (fenced[at]) return;
    for (const match of line.replace(/`[^`]*`/g, '').matchAll(BLOCK_REF)) ids.add(match[1]);
  });
  return ids;
}

/** 代码块之外的第一条占位行；写回整篇时用来拒绝缩减过的文本 */
export function findPlaceholderLine(markdown: string): string | undefined {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const fenced = fencedLines(lines);
  return lines.find((line, at) => !fenced[at] && PLACEHOLDER.test(line));
}

function headingsOf(nodes: Node[], above: string[] = []): Heading[] {
  const found: Heading[] = [];
  const open: Array<{ level: number; text: string }> = [];

  nodes.forEach((node, index) => {
    if (node.type === 'h') {
      const level = levelOf(node);
      const text = clean(node.content ?? '');
      while (open.length && open[open.length - 1].level >= level) open.pop();
      const chain = [...above, ...open.map((h) => h.text), text];
      open.push({ level, text });
      found.push({ node, level, text, chain, siblings: nodes, index });
    } else if (node.children) {
      found.push(...headingsOf(node.children, [...above, ...open.map((h) => h.text)]));
    }
  });
  return found;
}

function pickHeading(nodes: Node[], wanted: string): Heading {
  const headings = headingsOf(nodes);
  const list = (items: Heading[], withId: boolean) =>
    items
      .slice(0, MAX_LISTED)
      .map((h) => `- ${h.chain.join(` ${SEPARATOR} `)}  (h${h.level}${withId ? `, id ${h.node.id}` : ''})`)
      .join('\n') + (items.length > MAX_LISTED ? `\n- and ${items.length - MAX_LISTED} more` : '');

  const matching = (query: string) => {
    const path = query.split(SEPARATOR).map(clean);
    const whole = clean(query);
    return headings.filter(
      (h) =>
        h.node.id === whole ||
        h.text === whole ||
        (path.length <= h.chain.length &&
          path.every((part, i) => h.chain[h.chain.length - path.length + i] === part))
    );
  };

  let matches = matching(wanted);
  // "## Title" 这种写法
  if (!matches.length) matches = matching(wanted.replace(/^\s*#{1,6}\s+/, ''));

  if (!matches.length) {
    throw new Error(
      headings.length
        ? `No heading "${wanted}" in this note. Its headings:\n${list(headings, false)}`
        : `No heading "${wanted}": this note has no headings (check that the ID is a note's). Omit heading to read it.`
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `"${wanted}" matches ${matches.length} headings. Pass as heading either a longer path ` +
        `("Parent ${SEPARATOR} Title") or, when two paths are the same, the heading's id:\n${list(matches, true)}`
    );
  }
  return matches[0];
}
