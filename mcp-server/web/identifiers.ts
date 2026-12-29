/**
 * Refuse identifier-like numbers in task text.
 *
 * A task list is read by people and agents who do not need a person's government ID, card number,
 * or the number of a policy or account; a task should point to the record that holds it instead.
 * This module finds such values so the task API can refuse them. It never returns the value itself,
 * only its kind and a masked shape (every digit as '#').
 *
 * 规则（与提交扫描器相同的思路）：
 * - sin：9 位数字（可 3-3-3 分组，分隔符一致），首位不是 0 或 8，且通过 Luhn 校验。
 * - card：13–19 位数字（可按 4 位分组，或 Amex 4-6-5），首位 3–6，且通过 Luhn 校验。
 * - account：policy / account / acct / plan / contract / certificate / member / folio 等词之后
 *   40 个字符内的第一个 ID：6 位以上的数字串，或含 5 位以上数字的字母数字串。
 * 在数字规则之前，先把明显不是 ID 的东西（日期、时间戳、思源块 ID、GUID、十六进制哈希、
 * 带前缀的会话 ID、版本号/小数/IP、端口、2020 年代的时间戳、选项值）抹掉。
 * 邮箱和人名不在这里拦截：任务本来就会提到人。
 */

export type IdentifierKind = 'sin' | 'card' | 'account';

export interface IdentifierHit {
  kind: IdentifierKind;
  /** The value's shape with every digit replaced by '#' and letters after the first by '*'. */
  masked: string;
}

// 不是 ID 的数字形态；命中的字母数字字符替换成 x
const NOT_ID: RegExp[] = [
  /\b\d{14}-[a-z0-9]{7}\b/g, // SiYuan block id
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, // GUID
  /\b(?:ses|msg|per|prt|call|toolu|trig|session|wrk)_[A-Za-z0-9]+\b/g, // prefixed ids
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,64}\b/g, // hex hashes
  /\b20\d\d-?[01]\d-?[0-3]\d(?:[T _-]?[0-2]\d:?[0-5]\d(?::?[0-5]\d)?(?:\.\d+)?Z?)?\b/g, // dates, timestamps
  /\b\d+\.\d+(?:\.\d+)*\b/g, // decimals, versions, IPs
  /(?<=:)\d{2,5}\b/g, // ports
  /\b1[67]\d{11}\b/g, // epoch milliseconds (2020s)
  /\b1[67]\d{8}\b/g, // epoch seconds (2020s)
  /\b(?:choice|option(?:set)?|statuscode|statecode|value)\s*[:=]?\s*\d{6,10}\b/gi, // choice values
];

const SIN_RX = /(?<![\w.\-/])(\d{3})([ -]?)(\d{3})\2(\d{3})(?![\w\-/]|\.\d)/g;
const CARD_RX = /(?<![\w.\-/])(\d(?:[ -]?\d){12,18})(?![\w\-/]|\.\d)/g;
const CARD_GROUPED = /^(?:\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,3})?|\d{4}[ -]\d{6}[ -]\d{5})$/;
const ACCOUNT_KW =
  /\b(?:polic(?:y|ies)|pol\.|account|acct|a\/c|plan|contract|certificate|cert|member(?:ship)?|client\s*(?:no|number|#)|folio)\b/gi;
const ACCOUNT_ID = /(?<![\w/])(?:\d(?:[ -]?\d)+|[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9])(?![\w/])/g;
const ALNUM = /[\p{L}\p{N}]/u;

export function luhn(digits: string): boolean {
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  return total % 10 === 0;
}

/** Keep the shape, hide the content: digits -> '#', letters after the first of a word -> '*'. */
export function maskValue(value: string): string {
  let out = '';
  let firstLetterDone = false;
  for (const c of value) {
    if (/\d/.test(c)) out += '#';
    else if (/\p{L}/u.test(c)) {
      out += firstLetterDone ? '*' : c;
      firstLetterDone = true;
    } else {
      out += c;
      if ('@._ '.includes(c)) firstLetterDone = false;
    }
  }
  return out;
}

function blankSpans(text: string, patterns: RegExp[]): string {
  // 正则下标按 UTF-16 计，所以按 UTF-16 单元拆分，保证替换后下标与原文一一对应
  const units = text.split('');
  for (const rx of patterns) {
    rx.lastIndex = 0;
    for (const m of text.matchAll(rx)) {
      const start = m.index ?? 0;
      for (let i = start; i < start + m[0].length; i++) {
        if (ALNUM.test(units[i])) units[i] = 'x';
      }
    }
  }
  return units.join('');
}

/** Find SIN-, card- and policy/account-like identifiers in one piece of text. */
export function findIdentifiers(text: string): IdentifierHit[] {
  const hits: IdentifierHit[] = [];
  if (!text) return hits;
  const numeric = blankSpans(text, NOT_ID);
  const taken: Array<[number, number]> = [];
  const free = (s: number, e: number) => taken.every(([a, b]) => e <= a || s >= b);
  const add = (kind: IdentifierKind, s: number, e: number) => {
    hits.push({ kind, masked: maskValue(text.slice(s, e)) });
    taken.push([s, e]);
  };

  for (const m of numeric.matchAll(SIN_RX)) {
    const digits = m[1] + m[3] + m[4];
    if (digits[0] === '0' || digits[0] === '8' || !luhn(digits)) continue;
    add('sin', m.index!, m.index! + m[0].length);
  }

  for (const m of numeric.matchAll(CARD_RX)) {
    const raw = m[1];
    const seps = new Set(raw.match(/[ -]/g) ?? []);
    if (seps.size > 1) continue;
    const digits = raw.replace(/[ -]/g, '');
    if (seps.size && !CARD_GROUPED.test(raw)) continue; // 分组了，但不像卡号
    if (digits.length < 13 || digits.length > 19 || !'3456'.includes(digits[0]) || !luhn(digits)) continue;
    const s = m.index!;
    if (free(s, s + raw.length)) add('card', s, s + raw.length);
  }

  for (const k of numeric.matchAll(ACCOUNT_KW)) {
    const windowStart = k.index! + k[0].length;
    const window = numeric.slice(windowStart, windowStart + 40);
    for (const m of window.matchAll(ACCOUNT_ID)) {
      const tok = m[0].replace(/^[ -]+|[ -]+$/g, '');
      const digits = tok.replace(/\D/g, '').length;
      const pure = /^[\d -]+$/.test(tok);
      if (pure && digits < 6) continue;
      if (!pure && digits < 5) continue;
      const s = windowStart + m.index!;
      const e = s + m[0].length;
      if (free(s, e)) add('account', s, e);
      break; // 每个关键词只看其后的第一个 ID
    }
  }
  return hits;
}

const KIND_WORDS: Record<IdentifierKind, string> = {
  sin: 'a social insurance number',
  card: 'a card number',
  account: 'a policy or account number',
};

/**
 * The refusal message for one field, or null when the text is clean. The value is never echoed:
 * only its kind and masked shape.
 */
export function identifierRefusal(field: string, text: string): string | null {
  const hits = findIdentifiers(text);
  if (!hits.length) return null;
  const what = [...new Set(hits.map((h) => KIND_WORDS[h.kind]))].join(', ');
  const shapes = hits.map((h) => h.masked).join(', ');
  return (
    `"${field}" looks like it contains ${what} (${shapes}). ` +
    `This looks like a policy, account, SIN or card number. Don't put identifiers in tasks; ` +
    `reference the record instead (record id or link).`
  );
}
