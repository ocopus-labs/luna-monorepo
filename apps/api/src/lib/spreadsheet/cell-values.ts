/**
 * Reading the cells of an uploaded sheet the way an Indian shop types them
 * (RX-16). Every reader returns `null` for "not a value of this kind" and
 * never throws; the caller turns that into a row error in plain words.
 */

/** A decimal as a canonical string (`-1234.5` → `"-1234.5"`), with the Dr/Cr side when the cell carried one. */
export interface ParsedAmount {
  value: string;
  side: 'dr' | 'cr' | null;
}

const CURRENCY = /^(?:₹|rs\.?|inr)\s*/i;
const SIDE = /\s*\b(dr|cr)\.?$/i;

/** An amount cell being read: what is left of the text, its sign and side. */
interface Reading {
  s: string;
  negative: boolean;
  side: ParsedAmount['side'];
}

const flip = (a: Reading, s: string): Reading => ({
  ...a,
  negative: !a.negative,
  s,
});

/** `12,345.00 Dr` → side `dr`. */
function takeSide(a: Reading): Reading {
  const m = SIDE.exec(a.s);
  if (!m) return a;
  const side = m[1].toLowerCase() as 'dr' | 'cr';
  return { ...a, side, s: a.s.slice(0, m.index).trim() };
}

/** `(500)` is negative. */
function takeParentheses(a: Reading): Reading {
  return /^\(.*\)$/.test(a.s) ? flip(a, a.s.slice(1, -1).trim()) : a;
}

/** `-500` or `500-`. */
function takeSign(a: Reading): Reading {
  if (a.s.startsWith('-')) return flip(a, a.s.slice(1).trim());
  return a.s.endsWith('-') ? flip(a, a.s.slice(0, -1).trim()) : a;
}

/** `₹ -1,23,456` → `-123456` → negative `123456`. */
function stripCurrency(a: Reading): Reading {
  const s = a.s.replace(CURRENCY, '').replace(/[\s,\u00a0]/g, '');
  return s.startsWith('-') ? flip(a, s.slice(1)) : { ...a, s };
}

const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const ZERO = /^0(?:\.0*)?$/;

/** Excel's `1.2E+3` as a plain decimal (6 dp at most). */
function fromScientific(s: string): string | null {
  const n = Number(s);
  return Number.isFinite(n) ? n.toFixed(6).replace(/\.?0+$/, '') : null;
}

/** Digits as a canonical decimal string (`007` → `7`, `.5` → `0.5`), or null. */
function canonical(s: string): string | null {
  if (!NUMBER.test(s)) return null;
  const plain = /e/i.test(s) ? fromScientific(s) : s;
  if (plain === null) return null;
  const value = plain.replace(/^0+(?=\d)/, '').replace(/\.$/, '');
  return value.startsWith('.') ? `0${value}` : value;
}

/**
 * `1,23,456.50`, `₹ 1,23,456.50`, `Rs. 2,499`, `123456.5`, `(500)`,
 * `-500`, `500-`, `12,345.00 Dr`, `4,500 Cr`, Excel's `1.2E+3`. Commas are
 * dropped wherever they are (lakh or thousand grouping). A cell that is
 * a number already (an XLSX numeric cell) comes in as its JS string.
 */
export function parseAmount(
  raw: string | null | undefined,
): ParsedAmount | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  const start: Reading = { s, negative: false, side: null };
  const a = stripCurrency(takeSign(takeParentheses(takeSide(start))));
  const value = canonical(a.s);
  if (value === null) return null;
  const signed = a.negative && !ZERO.test(value) ? `-${value}` : value;
  return { value: signed, side: a.side };
}

/** A percentage: `12`, `12%`, `12.5 %`. */
export function parsePercent(raw: string | null | undefined): number | null {
  const s = (raw ?? '').trim().replace(/%$/, '').trim();
  const a = parseAmount(s);
  if (!a || a.side) return null;
  const n = Number(a.value);
  return Number.isFinite(n) ? n : null;
}

/** A whole number (credit days). */
export function parseInteger(raw: string | null | undefined): number | null {
  const a = parseAmount(raw);
  if (!a || a.side) return null;
  const n = Number(a.value);
  return Number.isInteger(n) ? n : null;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const within = (n: number, lo: number, hi: number) => n >= lo && n <= hi;
const daysIn = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad2 = (n: number) => String(n).padStart(2, '0');

function dateKey(y: number, m: number, d: number): string | null {
  if (!within(y, 1900, 2200)) return null;
  if (!within(m, 1, 12)) return null;
  if (!within(d, 1, daysIn(y, m))) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * A calendar date as `YYYY-MM-DD`: ISO (`2026-10-31`), Indian day-first
 * (`31-10-2026`, `31/10/26`, `31.10.2026`), `31-Oct-2026` / `31 Oct 2026`.
 * An XLSX date cell arrives as ISO already.
 */
export function parseDateKey(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return dateKey(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return dateKey(y, +m[2], +m[1]);
  }
  m = /^(\d{1,2})[-\s/]([a-z]{3})[a-z]*[-\s/,]*(\d{4})$/i.exec(s);
  if (m) {
    const mo = MONTHS[m[2].toLowerCase()];
    return mo ? dateKey(+m[3], mo, +m[1]) : null;
  }
  return null;
}

/** A code cell (SKU, barcode, HSN): trimmed, inner whitespace dropped for digit-only codes. */
export function parseCode(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (!s) return null;
  if (/^[\d\s]+$/.test(s)) return s.replace(/\s/g, '');
  return s;
}

/** True when Excel turned a long code into scientific notation (`8.90123E+12`): the digits are lost. */
export function isScientificCode(raw: string | null | undefined): boolean {
  return /^\d(?:\.\d+)?e\+\d+$/i.test((raw ?? '').trim());
}
