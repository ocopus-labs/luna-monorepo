import { Prisma } from '@prisma/client';
import {
  backfillGuestCopies,
  rekeyJson,
  rekeyPii,
  type SqlClient,
} from './pii-maintenance';
import { openContact, openText, sealContact, sealText } from './contact-seal';
import { customerPhoneIndex } from './customer-pii';
import {
  decryptField,
  encryptField,
  envelopeKeyId,
  isCiphertextEnvelope,
  keyIdOf,
} from './field-encryption';

const KEY_A = '0123456789abcdef'.repeat(4);
const KEY_B = 'fedcba9876543210'.repeat(4);
const INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const INDEX_KEY_2 = 'second-blind-index-key-32-chars!!!!';

const ENV_KEYS = [
  'FIELD_ENCRYPTION_KEY',
  'FIELD_ENCRYPTION_KEYS',
  'BLIND_INDEX_KEY',
  'BLIND_INDEX_KEY_VERSION',
  'BLIND_INDEX_KEY_PREVIOUS',
] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});
beforeEach(() => {
  process.env.FIELD_ENCRYPTION_KEY = KEY_A;
  process.env.BLIND_INDEX_KEY = INDEX_KEY;
  delete process.env.FIELD_ENCRYPTION_KEYS;
  delete process.env.BLIND_INDEX_KEY_VERSION;
  delete process.env.BLIND_INDEX_KEY_PREVIOUS;
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

type Row = Record<string, unknown>;

/**
 * An in-memory stand-in for the two raw statements the engine issues:
 * the keyset SELECT and the guarded single-row UPDATE. JSON columns are
 * selected as text (`::text`) and written as `::jsonb`, like Postgres.
 */
class FakeDb implements SqlClient {
  tables: Record<string, Row[]> = {};
  updates = 0;
  /** Called before each UPDATE (to simulate a concurrent write). */
  beforeUpdate?: (table: string, id: string) => void;

  $queryRaw<T>(q: Prisma.Sql): Promise<T> {
    const text = q.text;
    const table = /FROM "(\w+)"/.exec(text)![1];
    const cols = [
      ...text
        .slice(0, text.indexOf(' FROM '))
        .matchAll(/"(\w+)"(::text)?(?: AS "\w+")?/g),
    ];
    const [cursor, limit] = q.values as [string, number];
    const rows = (this.tables[table] ?? [])
      .filter((r) => (r.id as string) > cursor)
      .sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1))
      .slice(0, limit)
      .map((r) => {
        const out: Row = {};
        for (const [, c, asText] of cols) {
          const v = r[c];
          out[c] = asText && v != null ? JSON.stringify(v) : v;
        }
        return out;
      });
    return Promise.resolve(rows as T);
  }

  $executeRaw(q: Prisma.Sql): Promise<number> {
    const text = q.text;
    const vals = q.values;
    const table = /UPDATE "(\w+)"/.exec(text)![1];
    const v = (n: string) => vals[Number(n) - 1];
    const [setPart, wherePart] = text.split(' WHERE ');
    const id = v(/"id" = \$(\d+)/.exec(wherePart)![1]) as string;
    this.beforeUpdate?.(table, id);
    const row = (this.tables[table] ?? []).find((r) => r.id === id);
    if (!row) return Promise.resolve(0);
    for (const [, c, asText, n] of wherePart.matchAll(
      /"(\w+)"(::text)? IS NOT DISTINCT FROM \$(\d+)/g,
    )) {
      const cur =
        asText && row[c] != null ? JSON.stringify(row[c]) : (row[c] ?? null);
      if (cur !== (v(n) ?? null)) return Promise.resolve(0);
    }
    for (const [, c, n, json] of setPart.matchAll(
      /"(\w+)" = \$(\d+)(::jsonb)?/g,
    )) {
      const val = v(n);
      row[c] = json && typeof val === 'string' ? JSON.parse(val) : val;
    }
    this.updates += 1;
    return Promise.resolve(1);
  }
}

const isEnv = (v: unknown) => typeof v === 'string' && isCiphertextEnvelope(v);

function seedPlain(db: FakeDb) {
  db.tables = {
    orders: [
      {
        id: 'o1',
        customer_info: {
          name: 'Asha',
          phone: '+919876543210',
          email: 'a@b.co',
          paymentMethod: 'upi',
        },
        delivery_address: '12 MG Road',
        pricing: { total: 100 },
      },
      { id: 'o2', customer_info: { source: 'online' }, delivery_address: null },
      {
        id: 'o3',
        customer_info: sealContact({ name: 'B', phone: '+919800000000' }),
        delivery_address: 'REDACTED',
      },
    ],
    payments: [
      {
        id: 'p1',
        customer_info: { name: 'Asha', phone: '+919876543210' },
        billing_address: { line1: 'X' },
      },
    ],
    deliveries: [
      {
        id: 'd1',
        customer_phone: '+919876543210',
        customer_address: '12 MG Road',
      },
    ],
    waitlist_entries: [
      { id: 'w1', customer_phone: '+919876543210', phone_index: null },
    ],
    reservations: [
      {
        id: 'r1',
        customer_phone: '+919876543210',
        customer_email: 'a@b.co',
        phone_index: null,
      },
    ],
    receipt_deliveries: [{ id: 'rd1', recipient: 'a@b.co' }],
    device_tokens: [{ id: 't1', token: 'fcm-token-1', token_hash: null }],
  };
}

describe('backfillGuestCopies', () => {
  it('seals every plaintext copy and fills the blind indexes', async () => {
    const db = new FakeDb();
    seedPlain(db);
    const reports = await backfillGuestCopies(db, { batch: 2 });

    const o1 = db.tables.orders[0];
    const info = o1.customer_info as Row;
    expect(isEnv(info.phone)).toBe(true);
    expect(isEnv(info.email)).toBe(true);
    expect(info.paymentMethod).toBe('upi');
    expect(info.phoneIndex).toBe(customerPhoneIndex('+919876543210'));
    expect(openContact(info).phone).toBe('+919876543210');
    expect(openText(o1.delivery_address as string)).toBe('12 MG Road');
    // Money fields are never in the work list.
    expect(o1.pricing).toEqual({ total: 100 });

    expect(db.tables.orders[1].customer_info).toEqual({ source: 'online' });
    expect(db.tables.orders[2].delivery_address).toBe('REDACTED');

    const p1 = db.tables.payments[0];
    expect(isEnv((p1.customer_info as Row).phone)).toBe(true);
    expect(isEnv(p1.billing_address)).toBe(true);

    const d1 = db.tables.deliveries[0];
    expect(openText(d1.customer_phone as string)).toBe('+919876543210');
    expect(isEnv(d1.customer_address)).toBe(true);

    const w1 = db.tables.waitlist_entries[0];
    expect(isEnv(w1.customer_phone)).toBe(true);
    expect(w1.phone_index).toBe(customerPhoneIndex('+919876543210'));

    const r1 = db.tables.reservations[0];
    expect(isEnv(r1.customer_phone)).toBe(true);
    expect(isEnv(r1.customer_email)).toBe(true);
    expect(r1.phone_index).toBe(customerPhoneIndex('+919876543210'));

    expect(isEnv(db.tables.receipt_deliveries[0].recipient)).toBe(true);
    const t1 = db.tables.device_tokens[0];
    expect(openText(t1.token as string)).toBe('fcm-token-1');
    expect(t1.token_hash).toMatch(/^[0-9a-f]{64}$/);

    const orders = reports.find((r) => r.table === 'orders')!;
    expect(orders).toMatchObject({
      scanned: 3,
      updated: 1,
      raced: 0,
      failed: 0,
    });
  });

  it('is idempotent: a second run writes nothing', async () => {
    const db = new FakeDb();
    seedPlain(db);
    await backfillGuestCopies(db);
    const snapshot = JSON.stringify(db.tables);
    db.updates = 0;
    const second = await backfillGuestCopies(db);
    expect(db.updates).toBe(0);
    expect(second.every((r) => r.updated === 0)).toBe(true);
    expect(JSON.stringify(db.tables)).toBe(snapshot);
  });

  it('fills a missing index beside an already-sealed phone', async () => {
    const db = new FakeDb();
    db.tables = {
      waitlist_entries: [
        {
          id: 'w1',
          customer_phone: sealText('+919876543210'),
          phone_index: null,
        },
      ],
    };
    await backfillGuestCopies(db, { tables: ['waitlist_entries'] });
    expect(db.tables.waitlist_entries[0].phone_index).toBe(
      customerPhoneIndex('+919876543210'),
    );
  });

  it('dry run counts without writing', async () => {
    const db = new FakeDb();
    seedPlain(db);
    const reports = await backfillGuestCopies(db, { dryRun: true });
    expect(db.updates).toBe(0);
    expect(reports.find((r) => r.table === 'deliveries')!.updated).toBe(1);
    expect(db.tables.deliveries[0].customer_phone).toBe('+919876543210');
  });

  it('skips a row changed between read and write (raced), and a re-run seals it', async () => {
    const db = new FakeDb();
    db.tables = {
      deliveries: [
        { id: 'd1', customer_phone: '+919876543210', customer_address: 'A' },
      ],
    };
    db.beforeUpdate = (table, id) => {
      db.tables[table].find((r) => r.id === id)!.customer_address = 'B';
      db.beforeUpdate = undefined;
    };
    const [first] = await backfillGuestCopies(db, { tables: ['deliveries'] });
    expect(first).toMatchObject({ updated: 0, raced: 1 });
    expect(db.tables.deliveries[0].customer_address).toBe('B');
    const [second] = await backfillGuestCopies(db, { tables: ['deliveries'] });
    expect(second.updated).toBe(1);
    expect(openText(db.tables.deliveries[0].customer_address as string)).toBe(
      'B',
    );
  });

  it('refuses without an encryption key', async () => {
    delete process.env.FIELD_ENCRYPTION_KEY;
    await expect(backfillGuestCopies(new FakeDb())).rejects.toThrow(
      /FIELD_ENCRYPTION_KEY/,
    );
  });
});

describe('rekeyPii', () => {
  it('re-encrypts old-key and legacy envelopes under the current key', async () => {
    // Written under key A.
    const db = new FakeDb();
    db.tables = {
      customers: [
        {
          id: 'c1',
          phone: encryptField('+919876543210'),
          email: null,
          tax_id: null,
          address: null,
          phone_index: customerPhoneIndex('+919876543210'),
          email_index: null,
        },
      ],
      orders: [
        {
          id: 'o1',
          customer_info: sealContact({ name: 'A', phone: '+919876543210' }),
          delivery_address: sealText('12 MG Road'),
        },
      ],
    };
    // Rotate: B is current, A still accepted.
    process.env.FIELD_ENCRYPTION_KEY = KEY_B;
    process.env.FIELD_ENCRYPTION_KEYS = KEY_A;
    const kidB = keyIdOf(Buffer.from(KEY_B, 'hex'));

    await rekeyPii(db, { tables: ['customers', 'orders'] });
    const c1 = db.tables.customers[0];
    expect(envelopeKeyId(c1.phone as string)).toBe(kidB);
    const o1 = db.tables.orders[0];
    expect(envelopeKeyId((o1.customer_info as Row).phone as string)).toBe(kidB);
    expect(envelopeKeyId(o1.delivery_address as string)).toBe(kidB);

    // Key A can go: everything still opens with B alone.
    delete process.env.FIELD_ENCRYPTION_KEYS;
    expect(decryptField(c1.phone as string)).toBe('+919876543210');
    expect(openContact(o1.customer_info).phone).toBe('+919876543210');

    db.updates = 0;
    await rekeyPii(db, { tables: ['customers', 'orders'] });
    expect(db.updates).toBe(0);
  });

  it('rewrites stale blind indexes to the new version (columns and JSON)', async () => {
    const db = new FakeDb();
    db.tables = {
      reservations: [
        {
          id: 'r1',
          customer_phone: sealText('+919876543210'),
          customer_email: null,
          phone_index: customerPhoneIndex('+919876543210'),
        },
      ],
      orders: [
        {
          id: 'o1',
          customer_info: sealContact({ phone: '+919876543210' }),
          delivery_address: null,
        },
      ],
    };
    process.env.BLIND_INDEX_KEY = INDEX_KEY_2;
    process.env.BLIND_INDEX_KEY_VERSION = '2';
    process.env.BLIND_INDEX_KEY_PREVIOUS = INDEX_KEY;
    await rekeyPii(db, { tables: ['reservations', 'orders'] });
    const v2 = customerPhoneIndex('+919876543210');
    expect(v2.startsWith('b2:')).toBe(true);
    expect(db.tables.reservations[0].phone_index).toBe(v2);
    expect((db.tables.orders[0].customer_info as Row).phoneIndex).toBe(v2);
  });

  it('leaves an envelope no key opens untouched', async () => {
    const db = new FakeDb();
    process.env.FIELD_ENCRYPTION_KEY = KEY_B;
    const foreign = sealText('x')!;
    process.env.FIELD_ENCRYPTION_KEY = KEY_A; // B is not in the keyring now
    db.tables = {
      deliveries: [
        { id: 'd1', customer_phone: foreign, customer_address: null },
      ],
    };
    const [r] = await rekeyPii(db, { tables: ['deliveries'] });
    expect(r.updated).toBe(0);
    expect(db.tables.deliveries[0].customer_phone).toBe(foreign);
  });

  it('rekeyJson returns null when nothing is stale', () => {
    expect(rekeyJson({ a: sealText('x'), b: [1, 'plain'] })).toBeNull();
  });
});
