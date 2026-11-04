/**
 * What a tool result costs the model, as opposed to what it shows the
 * operator.
 *
 * A tool returns an envelope built for the panel (`mcp/tools/envelope.ts`):
 * column labels and formats for the table renderer, a `fields` list that
 * repeats a record's `data`, every row with every field, nulls included. The
 * UI needs all of it, and the stored transcript keeps all of it. The model
 * needs the values: this module is the `toModelOutput` the SDK applies to
 * what goes to the provider, now and when the turn is replayed later.
 *
 * Rules, all size-only (nothing is reworded, no number changes):
 *  - envelopes lose their display hints (`columns`, `fields`, formats);
 *  - nulls, empty strings and empty arrays/objects are dropped;
 *  - long strings are cut (`MAX_STRING`), long arrays capped (`MAX_ROWS`)
 *    with a `truncated` count so the model can say "showing 25 of 140";
 *  - depth is capped; anything deeper becomes a short marker.
 *
 * Import-free, so Jest can load it.
 */

export const MAX_ROWS = 25;
export const MAX_SERIES_POINTS = 62;
export const MAX_STRING = 240;
const MAX_DEPTH = 5;

/** Stub left in place of an old turn's tool result (`compactHistory`). */
export const OMITTED_RESULT = {
  omitted:
    'Earlier result not repeated to save space. Call the tool again if you need these figures.',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const EMPTY_SCALARS: ReadonlySet<unknown> = new Set([null, undefined, '']);

function isEmpty(value: unknown): boolean {
  if (EMPTY_SCALARS.has(value)) return true;
  if (typeof value !== 'object') return false;
  return Object.keys(value).length === 0;
}

function cutString(value: string): string {
  return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
}

function compactArray(value: unknown[], depth: number, maxRows: number) {
  const kept = value
    .slice(0, maxRows)
    .map((v) => compactValue(v, depth + 1, maxRows))
    .filter((v) => !isEmpty(v));
  return value.length > maxRows
    ? [...kept, { truncated: value.length - maxRows }]
    : kept;
}

function compactObject(
  value: Record<string, unknown>,
  depth: number,
  maxRows: number,
) {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    const c = compactValue(v, depth + 1, maxRows);
    if (!isEmpty(c)) out[key] = c;
  }
  return out;
}

/** Strip a plain value down to what carries information. */
export function compactValue(
  value: unknown,
  depth = 0,
  maxRows = MAX_ROWS,
): unknown {
  if (typeof value === 'string') return cutString(value);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? '[…]' : '{…}';
  return Array.isArray(value)
    ? compactArray(value, depth, maxRows)
    : compactObject(value as Record<string, unknown>, depth, maxRows);
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

type Envelope = Record<string, unknown>;

/**
 * Per envelope kind, the values worth sending. Empty entries (a missing
 * title or meta) are dropped by `compactValue`.
 */
const ENVELOPES: Readonly<Record<string, (o: Envelope) => unknown>> = {
  table: (o) => {
    const rows = listOf(o.rows);
    return compactValue({
      title: o.title,
      rows,
      meta: o.meta,
      totalRows: rows.length > MAX_ROWS ? rows.length : undefined,
    });
  },
  // `data` is the whole record; `fields` only repeats part of it.
  record: (o) =>
    compactValue({
      title: o.title,
      ...(o.data === undefined ? { fields: o.fields } : { data: o.data }),
    }),
  series: (o) =>
    compactValue(
      { title: o.title, unit: o.unit, points: listOf(o.points), meta: o.meta },
      0,
      MAX_SERIES_POINTS,
    ),
  text: (o) => compactValue({ title: o.title, text: o.text }),
  raw: (o) => compactValue({ title: o.title, data: o.data }),
};

/**
 * The model's view of one tool result. Envelopes (`kind`) are reduced to
 * their values; anything else is compacted as-is. A router result
 * (`search_tools`) is already small and passes through `compactValue`.
 */
export function compactToolOutput(output: unknown): unknown {
  const kind = isRecord(output) ? output.kind : undefined;
  const shape = typeof kind === 'string' ? ENVELOPES[kind] : undefined;
  return shape ? shape(output as Envelope) : compactValue(output);
}

/** The SDK `ToolResultOutput` for a compacted result. */
export function toModelJson(output: unknown): {
  type: 'json';
  value: never;
} {
  // `never`: the SDK's JSONValue type, without importing the ESM package.
  return { type: 'json', value: compactToolOutput(output) as never };
}
