/**
 * One ExcelJS cell value as the text an import reads (RX-16): numbers as
 * their JS string (`2499.5`), percent-formatted cells as their percentage
 * (`0.12` → `12`), dates `YYYY-MM-DD`, formulas their cached result, rich
 * text its text, errors and empty cells blank.
 */

const pad = (n: number) => String(n).padStart(2, '0');

function dateText(d: Date): string {
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function numberText(value: number, numFmt?: string): string {
  if (!Number.isFinite(value)) return '';
  const n = numFmt?.includes('%') ? value * 100 : value;
  // Drop float noise (0.1 + 0.2) without rounding real decimals away.
  return String(Number(n.toPrecision(15)));
}

interface RichText {
  richText: Array<{ text?: string }>;
}

const isRichText = (o: object): o is RichText =>
  'richText' in o && Array.isArray((o as RichText).richText);

/** A formula (its result), rich text, a hyperlink (its text) or an error. */
function objectText(o: object, numFmt?: string): string {
  if ('result' in o) return cellText(o.result, numFmt);
  if (isRichText(o)) return o.richText.map((p) => p.text ?? '').join('');
  if ('text' in o) return cellText(o.text, numFmt);
  return '';
}

type Reader = (value: unknown, numFmt?: string) => string;

/** By `typeof`; anything else (a bigint) as its string. */
const BY_TYPE: Partial<Record<string, Reader>> = {
  number: (v, f) => numberText(v as number, f),
  boolean: (v) => (v ? 'TRUE' : 'FALSE'),
  object: (v, f) =>
    v instanceof Date ? dateText(v) : objectText(v as object, f),
  string: (v) => v as string,
};

const otherText: Reader = (v) => `${v as number}`;

/** One ExcelJS cell value as text. */
export function cellText(value: unknown, numFmt?: string): string {
  if (value === null || value === undefined) return '';
  return (BY_TYPE[typeof value] ?? otherText)(value, numFmt);
}
