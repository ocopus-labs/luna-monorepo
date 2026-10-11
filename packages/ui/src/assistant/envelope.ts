/**
 * Tool result envelopes (agent contract §6). Detection is structural: a
 * payload is a `table` only if it also has `columns` and `rows`, because
 * business records legitimately carry a field called `kind`. Money is in
 * MAJOR units and a Prisma `Decimal` arrives as a string ("450.00"): parse,
 * never divide by 100.
 */

export type ValueFormat =
  | 'money'
  | 'date'
  | 'datetime'
  | 'number'
  | 'percent'
  | 'status'
  | 'boolean'
  | 'text';

export interface EnvelopeColumn {
  key: string;
  label: string;
  format?: ValueFormat;
}

export type Envelope =
  | {
      kind: 'table';
      title?: string;
      columns: EnvelopeColumn[];
      rows: Record<string, unknown>[];
      meta?: Record<string, unknown>;
    }
  | {
      kind: 'record';
      title?: string;
      fields: { label: string; value: unknown; format?: ValueFormat }[];
    }
  | {
      kind: 'series';
      title?: string;
      unit: 'money' | 'count';
      points: { t: string; v: number }[];
    }
  | { kind: 'text'; title?: string; text: string }
  | { kind: 'raw'; title?: string; data: unknown };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

/** The envelope inside a tool output, or null for anything else. */
export function toEnvelope(output: unknown): Envelope | null {
  if (!isRecord(output)) return null;
  const title = str(output.title);
  switch (output.kind) {
    case 'table':
      if (Array.isArray(output.columns) && Array.isArray(output.rows)) {
        return {
          kind: 'table',
          title,
          columns: output.columns.filter(isRecord).map((c) => ({
            key: String(c.key ?? ''),
            label: String(c.label ?? c.key ?? ''),
            format: str(c.format) as ValueFormat | undefined,
          })),
          rows: output.rows.filter(isRecord),
          meta: isRecord(output.meta) ? output.meta : undefined,
        };
      }
      return null;
    case 'record':
      if (Array.isArray(output.fields)) {
        return {
          kind: 'record',
          title,
          fields: output.fields.filter(isRecord).map((f) => ({
            label: String(f.label ?? ''),
            value: f.value,
            format: str(f.format) as ValueFormat | undefined,
          })),
        };
      }
      return null;
    case 'series':
      if (Array.isArray(output.points)) {
        return {
          kind: 'series',
          title,
          unit: output.unit === 'money' ? 'money' : 'count',
          points: output.points
            .filter(isRecord)
            .map((p) => ({ t: String(p.t ?? ''), v: toNumber(p.v) ?? 0 })),
        };
      }
      return null;
    case 'text':
      return typeof output.text === 'string' ? { kind: 'text', title, text: output.text } : null;
    case 'raw':
      return 'data' in output ? { kind: 'raw', title, data: output.data } : null;
    default:
      return null;
  }
}

/** Read a dotted path (`pricing.total`) out of a row. */
export function readPath(row: Record<string, unknown>, key: string): unknown {
  if (key in row) return row[key];
  let cur: unknown = row;
  for (const part of key.split('.')) {
    if (!isRecord(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return null;
}

export interface FormatContext {
  currency: string;
  timeZone: string;
  locale?: string;
  /** Overrides the built-in money formatter (the app passes client-core's). */
  formatMoney?: (amount: number, currency: string) => string;
}

function humanize(value: string): string {
  const s = value.replace(/[_-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

/** One value as text, by its declared format. Never throws. */
export function formatValue(value: unknown, format: ValueFormat | undefined, ctx: FormatContext): string {
  if (value === null || value === undefined || value === '') return '—';
  const locale = ctx.locale ?? 'en-IN';
  try {
    switch (format) {
      case 'money': {
        const n = toNumber(value);
        if (n === null) return String(value);
        return ctx.formatMoney
          ? ctx.formatMoney(n, ctx.currency)
          : new Intl.NumberFormat(locale, { style: 'currency', currency: ctx.currency }).format(n);
      }
      case 'number': {
        const n = toNumber(value);
        return n === null ? String(value) : new Intl.NumberFormat(locale).format(n);
      }
      case 'percent': {
        const n = toNumber(value);
        return n === null
          ? String(value)
          : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n)}%`;
      }
      case 'date':
      case 'datetime': {
        const d = new Date(String(value));
        if (Number.isNaN(d.getTime())) return String(value);
        return new Intl.DateTimeFormat(locale, {
          timeZone: ctx.timeZone,
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          ...(format === 'datetime' ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
        }).format(d);
      }
      case 'boolean':
        return value === true || value === 'true' ? 'Yes' : 'No';
      case 'status':
        return humanize(String(value));
      default:
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    }
  } catch {
    return String(value);
  }
}

/** True for formats rendered right-aligned in tabular figures. */
export function isNumericFormat(format: ValueFormat | undefined): boolean {
  return format === 'money' || format === 'number' || format === 'percent';
}
