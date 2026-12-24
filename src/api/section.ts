/**
 * 整页读取的两种缩减：只取一个标题下的章节；数据库与嵌入块各只留一行。
 *
 * 内核的 Markdown 导出会把数据库的每一行和嵌入的整篇内容展开进正文，几万字的页面能变成
 * 上百万字，而且展开之后与手写内容无法区分。所以缩减版不从导出结果里删，而是用
 * getChildBlocks 的逐块 Markdown 拼出来：那里数据库和嵌入块保持原样未展开，标题和代码块
 * 由块类型区分，不靠正则猜。没有可省略的内容且未指定标题时，仍走原来的导出，一字不变。
 */

import { unescapeIalValue } from '../utils/entities.js';
import type { SiyuanClient } from './client.js';

export interface SectionReadOptions {
  /** 标题文字、用 › 连接的标题路径、或标题块 ID */
  heading?: string;
  /** 数据库行和嵌入内容按导出原样返回 */
  includeEmbedded?: boolean;
}

export interface SectionReadResult {
  content: string;
  /** 正文不是整页时，需要放在回答开头的说明 */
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

interface Heading {
  node: Node;
  level: number;
  text: string;
  chain: string[];
  siblings: Node[];
  index: number;
}

const SEPARATOR = '›';
const NEVER_EXPANDED = new Set(['h', 'c', 'p', 't', 'm', 'av', 'query_embed']);
const EMBEDDED_MARK = /NodeAttributeView|\{\{/;
const HEADING_LINE = /^[\s>*+-]*(?:\d+\.\s+)?(?:\[[ xX]\]\s*)?#{1,6}\s/m;
const ROOT_EMBED = /^\{\{\s*select\s+\*\s+from\s+blocks\s+where\s+id\s*=\s*'(\d{14}-[0-9a-z]{7})'\s*\}\}$/i;
const MAX_LISTED = 200;

const isOmitted = (node: Node) => node.type === 'av' || node.type === 'query_embed';
const levelOf = (node: Node) => Number(node.subType?.slice(1)) || 6;
const clean = (text: string) =>
  unescapeIalValue(text)
    .replace(/[​-‍﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

export class SiyuanSectionApi {
  constructor(private client: SiyuanClient) {}

  async read(documentId: string, options: SectionReadOptions = {}): Promise<SectionReadResult> {
    const { heading, includeEmbedded = false } = options;

    if (heading === undefined) {
      if (includeEmbedded) return { content: await this.export(documentId), notes: [] };

      const nodes = await this.load(documentId, false);
      if (!countOmitted(nodes).total) return { content: await this.export(documentId), notes: [] };
      return this.shorten(await this.ownBlocks(documentId, nodes), []);
    }

    const found = pickHeading(await this.load(documentId, true), heading);
    const level = found.level;
    let end = found.index + 1;
    while (end < found.siblings.length) {
      const next = found.siblings[end];
      if (next.type === 'h' && levelOf(next) <= level) break;
      end++;
    }
    const blocks = found.siblings.slice(found.index, end);
    const section = `Section: ${found.chain.join(` ${SEPARATOR} `)} (only this section, not the whole page)`;

    if (includeEmbedded) {
      // 导出标题块会带上它下面的内容，也会带上整篇文档的 YAML 头，那部分不属于章节
      const content = (await this.export(found.node.id)).replace(/^---\n[\s\S]*?\n---\n\s*/, '');
      return { content, notes: [section] };
    }
    return this.shorten(blocks, [section]);
  }

  /** document_id 也可能是某个块的 ID；那时子块不含它自己，标题行会丢 */
  private async ownBlocks(id: string, children: Node[]): Promise<Node[]> {
    const response = await this.client.request<{ rootID?: string }>('/api/block/getBlockInfo', {
      id,
    });
    const rootID = response.data?.rootID;
    if (!rootID || rootID === id) return children;

    const found = headingsOf(await this.load(rootID, true)).find((h) => h.node.id === id);
    return found ? [found.node, ...children] : children;
  }

  private async export(id: string): Promise<string> {
    const response = await this.client.request<{ content: string }>('/api/export/exportMdContent', {
      id,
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

  private async shorten(blocks: Node[], notes: string[]): Promise<SectionReadResult> {
    const parts: string[] = [];
    for (const block of blocks) {
      let markdown = (block.markdown ?? '').replace(/\n+$/, '');
      if (isOmitted(block)) {
        markdown = await this.placeholder(block);
      } else {
        for (const inner of omittedWithin(block)) {
          markdown = splice(markdown, inner.markdown ?? '', await this.placeholder(inner));
        }
      }
      if (markdown.trim()) parts.push(markdown);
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
          `Never write this text back with update_document: that would delete them. ` +
          `Pass include_embedded: true to get them.`
      );
    }
    return { content: parts.join('\n\n'), notes };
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

/**
 * 在容器块的 Markdown 里把一个子块换成一行。容器给子块的每一行加了前缀（引述的 >、
 * 列表缩进），所以按行尾匹配并保留前缀。围栏代码里的同样文字不动。
 */
function splice(parent: string, child: string, replacement: string): string {
  const lines = parent.split('\n');
  const wanted = child.trim().split('\n');
  let fenced = false;

  for (let at = 0; at + wanted.length <= lines.length; at++) {
    if (/^[\s>*+-]*(```|~~~)/.test(lines[at])) fenced = !fenced;
    if (fenced) continue;
    if (!wanted.every((line, i) => lines[at + i].trimEnd().endsWith(line.trim()))) continue;

    const first = lines[at].trimEnd();
    const prefix = first.slice(0, first.length - wanted[0].trim().length);
    lines.splice(at, wanted.length, prefix + replacement);
    return lines.join('\n');
  }
  return `${parent}\n\n${replacement}`;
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
