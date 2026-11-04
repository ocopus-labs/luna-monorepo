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

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isRecord(value)) return Object.keys(value).length === 0;
  return false;
}

/** Strip a plain value down to what carries information. */
export function compactValue(
  value: unknown,
  depth = 0,
  maxRows = MAX_ROWS,
): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_STRING
      ? `${value.slice(0, MAX_STRING)}…`
      : value;
  }
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? '[…]' : '{…}';

  if (Array.isArray(value)) {
    const kept = value
      .slice(0, maxRows)
      .map((v) => compactValue(v, depth + 1, maxRows))
      .filter((v) => !isEmpty(v));
    return value.length > maxRows
      ? [...kept, { truncated: value.length - maxRows }]
      : kept;
  }

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    const c = compactValue(v, depth + 1, maxRows);
    if (!isEmpty(c)) out[key] = c;
  }
  return out;
}

/**
 * The model's view of one tool result. Envelopes (`kind`) are reduced to
 * their values; anything else is compacted as-is. A router result
 * (`search_tools`) is already small and passes through `compactValue`.
 */
export function compactToolOutput(output: unknown): unknown {
  if (!isRecord(output) || typeof output.kind !== 'string') {
    return compactValue(output);
  }
  const title = typeof output.title === 'string' ? output.title : undefined;
  const head = title ? { title } : {};
  switch (output.kind) {
    case 'table': {
      const rows = Array.isArray(output.rows) ? output.rows : [];
      return compactValue({
        ...head,
        rows,
        ...(output.meta ? { meta: output.meta } : {}),
        ...(rows.length > MAX_ROWS ? { totalRows: rows.length } : {}),
      });
    }
    case 'record':
      // `data` is the whole record; `fields` only repeats part of it.
      return compactValue({
        ...head,
        ...(output.data !== undefined
          ? { data: output.data }
          : { fields: output.fields }),
      });
    case 'series': {
      const points = Array.isArray(output.points) ? output.points : [];
      return compactValue(
        {
          ...head,
          unit: output.unit,
          points,
          ...(output.meta ? { meta: output.meta } : {}),
        },
        0,
        MAX_SERIES_POINTS,
      );
    }
    case 'text':
      return compactValue({ ...head, text: output.text });
    case 'raw':
      return compactValue({ ...head, data: output.data });
    default:
      return compactValue(output);
  }
}

/** The SDK `ToolResultOutput` for a compacted result. */
export function toModelJson(output: unknown): {
  type: 'json';
  value: never;
} {
  // `never`: the SDK's JSONValue type, without importing the ESM package.
  return { type: 'json', value: compactToolOutput(output) as never };
}
