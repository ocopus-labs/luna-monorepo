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

/**
 * `1,23,456.50`, `₹ 1,23,456.50`, `Rs. 2,499`, `123456.5`, `(500)`,
 * `-500`, `500-`, `12,345.00 Dr`, `4,500 Cr`, Excel's `1.2E+3`. Commas are
 * dropped wherever they are (lakh or thousand grouping). A cell that is
 * a number already (an XLSX numeric cell) comes in as its JS string.
 */
export function parseAmount(
  raw: string | null | undefined,
): ParsedAmount | null {
  let s = (raw ?? '').trim();
  if (!s) return null;
  let side: ParsedAmount['side'] = null;
  const sideMatch = SIDE.exec(s);
  if (sideMatch) {
    side = sideMatch[1].toLowerCase() as 'dr' | 'cr';
    s = s.slice(0, sideMatch.index).trim();
  }
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  s = s.replace(CURRENCY, '').replace(/[\s,\u00a0]/g, '');
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  }
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
  let value = s;
  if (/e/i.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    value = n.toFixed(6).replace(/\.?0+$/, '');
  }
  value = value.replace(/^0+(?=\d)/, '').replace(/\.$/, '');
  if (value.startsWith('.')) value = `0${value}`;
  const zero = /^0(?:\.0*)?$/.test(value);
  return { value: negative && !zero ? `-${value}` : value, side };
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

function dateKey(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > days) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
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
