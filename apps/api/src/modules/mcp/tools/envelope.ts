/**
 * Structured tool results.
 *
 * Every MCP tool used to return `JSON.stringify(result, null, 2)` inside a text
 * block. That is fine for a model and useless for a person: the assistant panel
 * rendered a 40-key JSON object at an operator who asked "how many orders are
 * open?". The envelope adds a small, honest description of *what the payload
 * is* — a table, a single record, a time series — so the UI can render it
 * without guessing, and so a chart can always ship its table alternative.
 *
 * Two properties are deliberate:
 *
 * 1. **Rows keep every field.** `columns` is a display hint, not a projection.
 *    Trimming the payload to the displayed columns would have hidden the rest
 *    of each record from the model too, so a follow-up question ("what's the
 *    phone number on that one?") would have needed a second tool call.
 * 2. **Columns degrade rather than fail.** A `prefer` list names the fields
 *    worth showing first; anything missing is skipped and the remaining
 *    columns are derived from the data. A renamed service field costs you a
 *    column ordering, never an empty table.
 *
 * External MCP clients see the envelope too. That is a change in payload shape
 * for them, but a self-describing one — `{kind, columns, rows}` reads at least
 * as well to a model as a bare array did.
 */

export type EnvelopeFormat =
  | 'money'
  | 'number'
  | 'percent'
  | 'date'
  | 'datetime'
  | 'boolean'
  | 'status'
  | 'text';

export interface EnvelopeColumn {
  /** Dotted path into the row — `pricing.total` reads a nested field. */
  key: string;
  label: string;
  format?: EnvelopeFormat;
}

export interface EnvelopeField {
  label: string;
  value: unknown;
  format?: EnvelopeFormat;
}

export interface EnvelopePoint {
  /** ISO date or a bucket label ('14:00', 'Mon'). */
  t: string;
  v: number;
}

export interface TableEnvelope {
  kind: 'table';
  title?: string;
  columns: EnvelopeColumn[];
  rows: Record<string, unknown>[];
  /** Everything the payload carried besides the rows — totals, pagination. */
  meta?: Record<string, unknown>;
}

export interface RecordEnvelope {
  kind: 'record';
  title?: string;
  fields: EnvelopeField[];
  /** The full record, so the model keeps every field the fields list omits. */
  data?: unknown;
}

export interface SeriesEnvelope {
  kind: 'series';
  title?: string;
  unit: 'money' | 'count';
  points: EnvelopePoint[];
  meta?: Record<string, unknown>;
}

export interface TextEnvelope {
  kind: 'text';
  title?: string;
  text: string;
}

export interface RawEnvelope {
  kind: 'raw';
  title?: string;
  data: unknown;
}

export type ToolResultEnvelope =
  TableEnvelope | RecordEnvelope | SeriesEnvelope | TextEnvelope | RawEnvelope;

/** The MCP tool return shape. */
export interface McpToolResult {
  content: { type: 'text'; text: string }[];
  [key: string]: unknown;
}

/**
 * How many columns a derived table shows.
 *
 * Six is what fits an assistant panel at a phone width without horizontal
 * scrolling. The rest of each row is still in the payload and reachable through
 * the Details view.
 */
export const MAX_TABLE_COLUMNS = 6;

/* -------------------------------------------------------------------------- *
 * Column derivation
 * -------------------------------------------------------------------------- */

/** Field-name suffixes that mean "an amount of money". */
const MONEY_KEY =
  /(amount|total|price|subtotal|revenue|cost|paid|due|balance|tax|discount|tip|fee|charge|value)$/i;
const DATE_KEY = /(at|date|time|on)$/i;
const PERCENT_KEY = /(percent|percentage|rate|share|margin)$/i;
const COUNT_KEY = /(count|quantity|qty|stock|points|orders|items|visits)$/i;

/** `orderNumber` → `Order number`; `pricing.total` → `Total`. */
export function humanizeKey(key: string): string {
  const leaf = key.split('.').pop() ?? key;
  const spaced = leaf
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Read a dotted path, returning undefined rather than throwing on a gap. */
export function readPath(row: unknown, key: string): unknown {
  let current: unknown = row;
  for (const segment of key.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Guess how a value should be displayed.
 *
 * Name first, then type. A Prisma `Decimal` serialises to a numeric *string*,
 * so `typeof value === 'number'` alone would miss every money field in the
 * schema — which is why the name check leads.
 */
export function inferFormat(key: string, value: unknown): EnvelopeFormat {
  const leaf = key.split('.').pop() ?? key;

  if (typeof value === 'boolean') return 'boolean';
  if (/^status$/i.test(leaf) || /Status$/.test(leaf)) return 'status';
  if (MONEY_KEY.test(leaf)) return 'money';
  if (PERCENT_KEY.test(leaf)) return 'percent';
  if (DATE_KEY.test(leaf)) return 'datetime';
  if (COUNT_KEY.test(leaf)) return 'number';
  if (typeof value === 'number') return 'number';
  return 'text';
}

/** A value that can sit in a table cell — scalars only. */
function isScalar(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

export interface ColumnOptions {
  /** Keys to show first, in this order. Missing ones are skipped silently. */
  prefer?: string[];
  /** Override the inferred format for specific keys. */
  formats?: Record<string, EnvelopeFormat>;
  /** Override the derived label for specific keys. */
  labels?: Record<string, string>;
  /** Keys never worth showing — blind indexes, foreign keys, internals. */
  hide?: string[];
  max?: number;
}

/**
 * Keys hidden from every derived table.
 *
 * `phoneIndex`/`emailIndex` are the blind-index hashes on `Customer`. They are
 * not readable, they are not useful, and putting a hash of someone's phone
 * number on screen next to their name invites exactly the wrong conclusion
 * about what the system stores.
 */
const ALWAYS_HIDDEN = new Set([
  'restaurantId',
  'phoneIndex',
  'emailIndex',
  'deletedAt',
  'auditTrail',
  'idempotencyKey',
  'idempotencyHash',
  'gatewayResponse',
]);

/**
 * Build a column list from the rows themselves.
 *
 * Preferred keys come first in the order given; the rest follow in the order
 * the data declares them, which is the order the service author chose and is
 * usually more sensible than alphabetical.
 */
export function deriveColumns(
  rows: Record<string, unknown>[],
  options: ColumnOptions = {},
): EnvelopeColumn[] {
  const max = options.max ?? MAX_TABLE_COLUMNS;
  const hidden = new Set([...ALWAYS_HIDDEN, ...(options.hide ?? [])]);
  const sample = rows.slice(0, 5);
  if (!sample.length) return [];

  const chosen: string[] = [];

  for (const key of options.prefer ?? []) {
    if (hidden.has(key)) continue;
    // Present on any sampled row — a field that is null on the first row but
    // set on the rest is still worth a column.
    if (sample.some((row) => readPath(row, key) !== undefined))
      chosen.push(key);
  }

  if (chosen.length < max) {
    for (const key of Object.keys(sample[0])) {
      if (chosen.length >= max) break;
      if (hidden.has(key) || chosen.includes(key)) continue;
      if (key === 'id' || key.endsWith('Id')) continue;
      if (!sample.some((row) => isScalar(row[key]) && row[key] !== undefined))
        continue;
      chosen.push(key);
    }
  }

  return chosen.slice(0, max).map((key) => {
    const value = sample
      .map((row) => readPath(row, key))
      .find((v) => v !== undefined && v !== null);
    return {
      key,
      label: options.labels?.[key] ?? humanizeKey(key),
      format: options.formats?.[key] ?? inferFormat(key, value),
    };
  });
}

/* -------------------------------------------------------------------------- *
 * Result builders
 * -------------------------------------------------------------------------- */

/** Wrap an envelope in the MCP text-content shape tools must return. */
export function envelopeResult(envelope: ToolResultEnvelope): McpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(envelope, null, 2) }],
  };
}

function asRows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is Record<string, unknown> =>
      typeof row === 'object' && row !== null && !Array.isArray(row),
  );
}

export interface TableOptions extends ColumnOptions {
  title?: string;
  /** Extra context to keep alongside the rows — totals, pagination, filters. */
  meta?: Record<string, unknown>;
  /** Supply columns outright instead of deriving them. */
  columns?: EnvelopeColumn[];
}

/**
 * A list of records.
 *
 * `rows` is whatever the service returned for the collection; anything that is
 * not an array of objects falls back to a `raw` envelope rather than rendering
 * an empty table, because an empty table asserts "there is nothing here" and
 * that is a different claim from "this wasn't a list".
 */
export function tableResult(
  rows: unknown,
  options: TableOptions = {},
): McpToolResult {
  if (!Array.isArray(rows)) return rawResult(rows, options.title);

  const parsed = asRows(rows);
  return envelopeResult({
    kind: 'table',
    ...(options.title ? { title: options.title } : {}),
    columns: options.columns ?? deriveColumns(parsed, options),
    rows: parsed,
    ...(options.meta && Object.keys(options.meta).length
      ? { meta: options.meta }
      : {}),
  });
}

/**
 * A table plus the rest of a paginated payload.
 *
 * Saves every call site the same three lines: pull the array out by name, keep
 * the remaining top-level keys as meta so totals and cursors are not lost.
 */
export function paginatedTableResult(
  payload: unknown,
  rowsKey: string,
  options: TableOptions = {},
): McpToolResult {
  if (typeof payload !== 'object' || payload === null) {
    return rawResult(payload, options.title);
  }
  const record = payload as Record<string, unknown>;
  const rows = record[rowsKey];
  if (!Array.isArray(rows)) return rawResult(payload, options.title);

  const meta: Record<string, unknown> = { ...options.meta };
  for (const [key, value] of Object.entries(record)) {
    if (key !== rowsKey) meta[key] = value;
  }

  return tableResult(rows, { ...options, meta });
}

export interface RecordOptions {
  title?: string;
  /** Fields to show, in order. Missing ones are skipped. */
  prefer?: string[];
  formats?: Record<string, EnvelopeFormat>;
  labels?: Record<string, string>;
  hide?: string[];
  max?: number;
}

/**
 * Look through a single-key wrapper object.
 *
 * Services return their payload wrapped far more often than not —
 * `getStats` answers `{ stats: {...} }`, others `{ customer }`, `{ summary }`.
 * `deriveColumns` only takes scalar-valued keys, so a wrapper's one object key
 * is skipped and every field is lost: `get-customer-stats` rendered as
 * "Nothing to show." on a card whose own answer, in the same turn, quoted the
 * five numbers inside it. The model reads `data` and never noticed; the
 * operator saw an empty card and had no reason to trust the sentence above it.
 *
 * Only the unambiguous case — exactly one own key, holding a plain object.
 * With two keys there is no way to tell a wrapper from a small record.
 */
function unwrapSingleKey(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const keys = Object.keys(data);
  if (keys.length !== 1) return data;
  const inner = data[keys[0]];
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) {
    return data;
  }
  return inner as Record<string, unknown>;
}

/**
 * A single entity.
 *
 * Keeps the whole record in `data` — the summary fields are for the operator,
 * the full object is for the model's next question.
 */
export function recordResult(
  data: unknown,
  options: RecordOptions = {},
): McpToolResult {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return rawResult(data, options.title);
  }

  // Fields are derived from the unwrapped payload; `data` keeps the original
  // shape, so a follow-up question the model answers from it still lines up
  // with what the tool actually returned.
  const source = unwrapSingleKey(data as Record<string, unknown>);

  const columns = deriveColumns([source], {
    prefer: options.prefer,
    formats: options.formats,
    labels: options.labels,
    hide: options.hide,
    max: options.max ?? 10,
  });

  return envelopeResult({
    kind: 'record',
    ...(options.title ? { title: options.title } : {}),
    fields: columns.map((column) => ({
      label: column.label,
      value: readPath(source, column.key),
      ...(column.format ? { format: column.format } : {}),
    })),
    data,
  });
}

export interface SeriesOptions {
  title?: string;
  meta?: Record<string, unknown>;
}

/**
 * A time series — revenue by day, orders by hour.
 *
 * `points` is normalised to `{t, v}` at the tool, not at the renderer, because
 * every source names those two fields differently and the renderer should not
 * have to know which service it is looking at.
 */
export function seriesResult(
  points: EnvelopePoint[],
  unit: 'money' | 'count',
  options: SeriesOptions = {},
): McpToolResult {
  return envelopeResult({
    kind: 'series',
    ...(options.title ? { title: options.title } : {}),
    unit,
    points,
    ...(options.meta && Object.keys(options.meta).length
      ? { meta: options.meta }
      : {}),
  });
}

/**
 * Map an arbitrary collection into series points.
 *
 * Returns null when the shape does not fit, so the caller can fall back to a
 * table rather than plotting nonsense.
 */
export function toPoints(
  rows: unknown,
  tKey: string,
  vKey: string,
): EnvelopePoint[] | null {
  if (!Array.isArray(rows) || !rows.length) return null;
  const points: EnvelopePoint[] = [];
  for (const row of rows) {
    const t = readPath(row, tKey);
    const v = readPath(row, vKey);
    const numeric = typeof v === 'string' ? Number(v) : v;
    if (typeof numeric !== 'number' || Number.isNaN(numeric)) return null;
    // A date column arrives as a string and an hour bucket as a number; an
    // object would stringify to "[object Object]" and silently produce an axis
    // of identical labels, so it fails the shape check instead.
    if (typeof t !== 'string' && typeof t !== 'number') return null;
    points.push({ t: String(t), v: numeric });
  }
  return points;
}

export function textResult(text: string, title?: string): McpToolResult {
  return envelopeResult({
    kind: 'text',
    ...(title ? { title } : {}),
    text,
  });
}

/**
 * Anything that has no better shape.
 *
 * Explicitly part of the contract rather than a gap in it: a tool that returns
 * a nested configuration object should say so, and the UI renders it as
 * collapsible JSON knowing that is the intent.
 */
export function rawResult(data: unknown, title?: string): McpToolResult {
  return envelopeResult({
    kind: 'raw',
    ...(title ? { title } : {}),
    data,
  });
}
