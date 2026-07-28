import {
  deriveColumns,
  humanizeKey,
  inferFormat,
  paginatedTableResult,
  readPath,
  recordResult,
  seriesResult,
  tableResult,
  textResult,
  rawResult,
  toPoints,
  type ToolResultEnvelope,
} from './envelope';

/** Tools return MCP content blocks; the envelope is the JSON inside. */
function unwrap(result: {
  content: { type: 'text'; text: string }[];
}): ToolResultEnvelope {
  return JSON.parse(result.content[0].text) as ToolResultEnvelope;
}

describe('humanizeKey', () => {
  it.each([
    ['orderNumber', 'Order number'],
    ['pricing.total', 'Total'],
    ['total_revenue', 'Total revenue'],
    ['sku', 'Sku'],
    ['isAvailable', 'Is available'],
  ])('%s -> %s', (input, expected) => {
    expect(humanizeKey(input)).toBe(expected);
  });
});

describe('readPath', () => {
  it('reads a nested value', () => {
    expect(readPath({ pricing: { total: 450 } }, 'pricing.total')).toBe(450);
  });

  it('returns undefined rather than throwing on a missing branch', () => {
    expect(readPath({ pricing: null }, 'pricing.total')).toBeUndefined();
    expect(readPath(undefined, 'a.b')).toBeUndefined();
  });
});

describe('inferFormat', () => {
  it('treats money-named fields as money even when the value is a string', () => {
    // Prisma Decimal serialises to a numeric string; a type-first check would
    // classify every amount in the schema as text.
    expect(inferFormat('amount', '450.00')).toBe('money');
    expect(inferFormat('pricing.total', '450.00')).toBe('money');
    expect(inferFormat('totalValue', 12)).toBe('money');
  });

  it('recognises statuses, dates, counts and booleans', () => {
    expect(inferFormat('status', 'active')).toBe('status');
    expect(inferFormat('paymentStatus', 'paid')).toBe('status');
    expect(inferFormat('createdAt', '2026-07-28')).toBe('datetime');
    expect(inferFormat('orderCount', 4)).toBe('number');
    expect(inferFormat('isAvailable', true)).toBe('boolean');
  });

  it('falls back to text', () => {
    expect(inferFormat('name', 'Paneer Tikka')).toBe('text');
  });
});

describe('deriveColumns', () => {
  const rows = [
    { id: 'a', restaurantId: 'r1', name: 'One', price: 10, tags: ['x'] },
    { id: 'b', restaurantId: 'r1', name: 'Two', price: 20, tags: [] },
  ];

  it('puts preferred keys first, in the order given', () => {
    const columns = deriveColumns(rows, { prefer: ['price', 'name'] });
    expect(columns.map((c) => c.key)).toEqual(['price', 'name']);
  });

  it('skips preferred keys the data does not have', () => {
    const columns = deriveColumns(rows, { prefer: ['name', 'nonexistent'] });
    expect(columns.map((c) => c.key)).not.toContain('nonexistent');
  });

  it('never shows ids or the tenant key', () => {
    const columns = deriveColumns(rows);
    expect(columns.map((c) => c.key)).toEqual(['name', 'price']);
  });

  it('hides the blind-index columns', () => {
    // A hash of someone's phone number rendered beside their name reads as
    // "this is how we store it", which is both wrong and alarming.
    const columns = deriveColumns([
      { name: 'A', phone: '+91...', phoneIndex: 'deadbeef' },
    ]);
    expect(columns.map((c) => c.key)).not.toContain('phoneIndex');
  });

  it('caps the column count', () => {
    const wide = [
      Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, i])),
    ];
    expect(deriveColumns(wide)).toHaveLength(6);
    expect(deriveColumns(wide, { max: 3 })).toHaveLength(3);
  });

  it('keeps a column whose first row is null but later rows are set', () => {
    const sparse = [
      { name: 'A', note: null },
      { name: 'B', note: 'hi' },
    ];
    expect(deriveColumns(sparse, { prefer: ['note'] })[0].key).toBe('note');
  });

  it('resolves dotted paths for label and format', () => {
    const [column] = deriveColumns([{ pricing: { total: 450 } }], {
      prefer: ['pricing.total'],
    });
    expect(column).toEqual({
      key: 'pricing.total',
      label: 'Total',
      format: 'money',
    });
  });

  it('returns nothing for an empty row set', () => {
    expect(deriveColumns([])).toEqual([]);
  });
});

describe('tableResult', () => {
  it('keeps every field on the row, not just the displayed columns', () => {
    // The columns are a display hint. Trimming rows to them would hide the
    // rest of the record from the model as well, costing a second tool call
    // for any follow-up question.
    const envelope = unwrap(
      tableResult([{ name: 'A', price: 1, secretNote: 'kept' }], {
        prefer: ['name'],
        max: 1,
      }),
    );
    expect(envelope.kind).toBe('table');
    if (envelope.kind !== 'table') throw new Error('wrong kind');
    expect(envelope.columns).toHaveLength(1);
    expect(envelope.rows[0]).toEqual({
      name: 'A',
      price: 1,
      secretNote: 'kept',
    });
  });

  it('falls back to raw for a non-array payload', () => {
    // An empty table asserts "there is nothing here", which is a different
    // claim from "this was not a list".
    expect(unwrap(tableResult({ not: 'an array' })).kind).toBe('raw');
  });

  it('drops non-object entries rather than rendering blank rows', () => {
    const envelope = unwrap(tableResult(['a', 1, { name: 'A' }]));
    if (envelope.kind !== 'table') throw new Error('wrong kind');
    expect(envelope.rows).toEqual([{ name: 'A' }]);
  });

  it('omits meta when there is none', () => {
    const envelope = unwrap(tableResult([{ a: 1 }]));
    expect(envelope).not.toHaveProperty('meta');
  });
});

describe('paginatedTableResult', () => {
  it('splits the rows out and keeps the rest as meta', () => {
    const envelope = unwrap(
      paginatedTableResult(
        { orders: [{ orderNumber: 'ORD-1' }], total: 42 },
        'orders',
      ),
    );
    if (envelope.kind !== 'table') throw new Error('wrong kind');
    expect(envelope.rows).toHaveLength(1);
    expect(envelope.meta).toEqual({ total: 42 });
  });

  it('falls back to raw when the named key is not an array', () => {
    expect(unwrap(paginatedTableResult({ orders: null }, 'orders')).kind).toBe(
      'raw',
    );
    expect(unwrap(paginatedTableResult(null, 'orders')).kind).toBe('raw');
  });
});

describe('recordResult', () => {
  it('summarises into fields while keeping the whole record', () => {
    const envelope = unwrap(
      recordResult(
        { orderNumber: 'ORD-1', pricing: { total: 450 }, internal: 'kept' },
        { prefer: ['orderNumber', 'pricing.total'], max: 2 },
      ),
    );
    if (envelope.kind !== 'record') throw new Error('wrong kind');
    expect(envelope.fields).toEqual([
      { label: 'Order number', value: 'ORD-1', format: 'text' },
      { label: 'Total', value: 450, format: 'money' },
    ]);
    expect(envelope.data).toHaveProperty('internal', 'kept');
  });

  it('falls back to raw for an array or a scalar', () => {
    expect(unwrap(recordResult([{ a: 1 }])).kind).toBe('raw');
    expect(unwrap(recordResult('hello')).kind).toBe('raw');
    expect(unwrap(recordResult(null)).kind).toBe('raw');
  });

  // `get-customer-stats` rendered as an empty card reading "Nothing to show."
  // while the answer beside it quoted the numbers: `getStats` returns
  // `{ stats: {...} }`, and a lone object-valued key yields no columns.
  it('looks through a single-key wrapper', () => {
    const envelope = unwrap(
      recordResult({ stats: { total: 5, active: 5, newThisMonth: 2 } }),
    );
    if (envelope.kind !== 'record') throw new Error('wrong kind');
    expect(envelope.fields.map((f) => f.label)).toEqual([
      'Total',
      'Active',
      'New this month',
    ]);
    expect(envelope.fields[0].value).toBe(5);
    // The original shape survives for the model's next question.
    expect(envelope.data).toEqual({
      stats: { total: 5, active: 5, newThisMonth: 2 },
    });
  });

  it('leaves a two-key record alone — a wrapper cannot be told from a record', () => {
    const envelope = unwrap(
      recordResult({ customer: { name: 'A' }, orders: { count: 2 } }),
    );
    if (envelope.kind !== 'record') throw new Error('wrong kind');
    expect(envelope.fields).toEqual([]);
  });
});

describe('toPoints', () => {
  it('maps rows onto {t, v}', () => {
    expect(
      toPoints([{ date: '2026-07-01', revenue: 100 }], 'date', 'revenue'),
    ).toEqual([{ t: '2026-07-01', v: 100 }]);
  });

  it('coerces numeric strings, which is how Decimal arrives', () => {
    expect(toPoints([{ d: 'x', v: '12.50' }], 'd', 'v')).toEqual([
      { t: 'x', v: 12.5 },
    ]);
  });

  it('returns null when the shape does not fit, so the caller can use a table', () => {
    expect(toPoints([{ d: 'x', v: 'not a number' }], 'd', 'v')).toBeNull();
    expect(toPoints([{ v: 1 }], 'missing', 'v')).toBeNull();
    expect(toPoints([], 'd', 'v')).toBeNull();
    expect(toPoints('nope', 'd', 'v')).toBeNull();
  });
});

describe('seriesResult / textResult / rawResult', () => {
  it('carries the unit so the renderer knows how to label the axis', () => {
    const envelope = unwrap(
      seriesResult([{ t: '2026-07-01', v: 100 }], 'money', {
        title: 'Revenue',
      }),
    );
    expect(envelope).toEqual({
      kind: 'series',
      title: 'Revenue',
      unit: 'money',
      points: [{ t: '2026-07-01', v: 100 }],
    });
  });

  it('round-trips text and raw', () => {
    expect(unwrap(textResult('hello'))).toEqual({
      kind: 'text',
      text: 'hello',
    });
    expect(unwrap(rawResult({ a: 1 }, 'Config'))).toEqual({
      kind: 'raw',
      title: 'Config',
      data: { a: 1 },
    });
  });
});
