/**
 * The assistant's markdown subset (assistant brief §5.0 `MessageText`):
 * paragraphs, headings (rendered as strong lines), bullet and numbered lists,
 * fenced code, GFM pipe tables, and inline **bold**, *italic*, `code` and
 * [links](…). It produces tokens, never HTML, so nothing the model writes can
 * reach the DOM as markup. Links are kept only when they resolve to the app's
 * own origin; anything else renders as its text.
 */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; children: Inline[] };

export type Block =
  | { kind: 'paragraph'; inline: Inline[] }
  | { kind: 'heading'; inline: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'code'; text: string }
  | { kind: 'table'; header: Inline[][]; rows: Inline[][][]; numeric: boolean[] };

/** Resolve `href` against `origin`; return the same-origin path or null. */
export function safeHref(href: string, origin: string | null): string | null {
  const raw = href.trim();
  if (!raw) return null;
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  if (!origin) return null;
  try {
    const url = new URL(raw, origin);
    if (url.origin !== new URL(origin).origin) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function parseInline(text: string, origin: string | null): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ kind: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out.push({ kind: 'code', text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ kind: 'strong', children: parseInline(text.slice(i + 2, end), origin) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === '*' || ch === '_') && text[i + 1] !== ch && text[i + 1] !== ' ') {
      const end = text.indexOf(ch, i + 1);
      const prev = i === 0 ? ' ' : (text[i - 1] ?? ' ');
      if (end > i + 1 && /[\s(]/.test(prev)) {
        flush();
        out.push({ kind: 'em', children: parseInline(text.slice(i + 1, end), origin) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const close = text.indexOf('](', i + 1);
      const end = close > 0 ? text.indexOf(')', close + 2) : -1;
      if (close > i && end > close) {
        flush();
        const label = parseInline(text.slice(i + 1, close), origin);
        const href = safeHref(text.slice(close + 2, end), origin);
        if (href) out.push({ kind: 'link', href, children: label });
        else out.push(...label);
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;

function cells(line: string): string[] {
  const m = TABLE_ROW.exec(line);
  const body = m?.[1] ?? line;
  return body.split('|').map((c) => c.trim());
}

const NUMERIC_CELL = /^[-+]?[₹$€£]?\s?[\d,]+(\.\d+)?\s?%?$/;

export function parseMarkdown(source: string, origin: string | null = null): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) {
      blocks.push({ kind: 'paragraph', inline: parseInline(para.join(' '), origin) });
    }
    para = [];
  };

  const at = (n: number): string => lines[n] ?? '';
  for (let i = 0; i < lines.length; i++) {
    const line = at(i);
    if (line.trim().startsWith('```')) {
      flushPara();
      const code: string[] = [];
      i++;
      while (i < lines.length && !at(i).trim().startsWith('```')) {
        code.push(at(i));
        i++;
      }
      blocks.push({ kind: 'code', text: code.join('\n') });
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEP.test(at(i + 1))) {
      flushPara();
      const header = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && TABLE_ROW.test(at(i))) {
        rows.push(cells(at(i)));
        i++;
      }
      i--;
      const numeric = header.map(
        (_, c) => rows.length > 0 && rows.every((r) => !r[c] || NUMERIC_CELL.test(r[c] ?? '')),
      );
      blocks.push({
        kind: 'table',
        header: header.map((h) => parseInline(h, origin)),
        rows: rows.map((r) => header.map((_, c) => parseInline(r[c] ?? '', origin))),
        numeric,
      });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flushPara();
      blocks.push({ kind: 'heading', inline: parseInline(heading[1] ?? '', origin) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      flushPara();
      const ordered = !!numbered;
      const items: Inline[][] = [];
      const re = ordered ? NUMBERED : BULLET;
      while (i < lines.length) {
        const m = re.exec(at(i));
        if (!m) break;
        items.push(parseInline(m[1] ?? '', origin));
        i++;
      }
      i--;
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }
    para.push(line.trim());
  }
  flushPara();
  return blocks;
}

/** Plain text of inline tokens (for copy and accessible names). */
export function inlineText(inline: Inline[]): string {
  return inline
    .map((t) => (t.kind === 'text' || t.kind === 'code' ? t.text : inlineText(t.children)))
    .join('');
}
