import { randomBytes } from 'crypto';
import { blindIndex } from 'src/lib/crypto';
import { customerIdsByPhone, importCustomers } from './customer-import';

/**
 * RX-16: imported customers, on the encrypted path. Phones match through
 * the blind index (every candidate during a key rotation), or the plaintext
 * E.164 column with no key (dev); new rows carry ciphertext and the index.
 */
interface Row {
  id: string;
  businessId: string;
  name: string;
  phone: string | null;
  phoneIndex: string | null;
  status: string;
  email?: string | null;
  address?: unknown;
}

type Where = Record<string, unknown>;

const LIVE = ['active', 'inactive'];

/** The `findMany` filter the import sends: business, live, index or phone. */
function matchesWhere(r: Row, where: Where): boolean {
  if (r.businessId !== where.businessId || !LIVE.includes(r.status))
    return false;
  const byIndex = (where.phoneIndex as { in?: string[] } | undefined)?.in;
  if (byIndex) return !!r.phoneIndex && byIndex.includes(r.phoneIndex);
  const byPhone = (where.phone as { in?: string[] } | undefined)?.in ?? [];
  return byPhone.includes(r.phone ?? '');
}

/** The unique `(business_id, phone_index)` that `skipDuplicates` relies on. */
const indexTaken = (rows: readonly Row[], d: Omit<Row, 'id' | 'status'>) =>
  !!d.phoneIndex &&
  rows.some(
    (r) => r.businessId === d.businessId && r.phoneIndex === d.phoneIndex,
  );

function fakePrisma(rows: Row[], audit: unknown[] = []) {
  const customer = {
    findMany: ({ where }: { where: Where }) =>
      Promise.resolve(rows.filter((r) => matchesWhere(r, where))),
    createMany: ({ data }: { data: Array<Omit<Row, 'id' | 'status'>> }) => {
      const before = rows.length;
      for (const d of data) {
        if (indexTaken(rows, d)) continue;
        rows.push({ id: `c${rows.length + 1}`, status: 'active', ...d });
      }
      return Promise.resolve({ count: rows.length - before });
    },
  };
  const auditLog = {
    create: ({ data }: { data: unknown }) => {
      audit.push(data);
      return Promise.resolve(data);
    },
  };
  const tx = { customer, auditLog };
  return {
    ...tx,
    $transaction: <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };
}

const actor = { userId: 'u1' };

describe('customer import (RX-16, encrypted path)', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('with keys: ciphertext + blind index; the same phones again create nobody; audit is counts only', async () => {
    process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');
    const rows: Row[] = [];
    const audit: unknown[] = [];
    const db = fakePrisma(rows, audit) as never;
    const input = [
      {
        name: 'Asha',
        phoneE164: '+919876543210',
        email: 'asha@example.test',
        city: 'Pune',
        pincode: '411001',
      },
      { name: 'Ravi', phoneE164: '+919876543211' },
    ];
    const first = await importCustomers(db, 'b1', input, actor);
    expect(first.created).toBe(2);
    expect(first.ids.size).toBe(2);
    expect(rows[0].phone).not.toContain('9876543210');
    expect(rows[0].email).not.toContain('asha');
    expect(rows[0].phoneIndex).toBe(blindIndex('+919876543210'));
    const again = await importCustomers(db, 'b1', input, actor);
    expect(again.created).toBe(0);
    expect(again.ids).toEqual(first.ids);
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toMatch(/9876|asha|Asha|Ravi/);
    expect(audit[0]).toMatchObject({
      action: 'customer.import',
      details: { rows: 2, created: 2, existing: 0 },
    });
  });

  it('a phone taken by another writer between the read and the insert is found, not lost', async () => {
    process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');
    const rows: Row[] = [];
    const db = fakePrisma(rows) as never;
    const original = (
      db as {
        customer: { createMany: (a: unknown) => Promise<{ count: number }> };
      }
    ).customer.createMany;
    (db as { customer: { createMany: unknown } }).customer.createMany = (
      args: unknown,
    ) => {
      // The POS creates the same customer just before our insert.
      rows.push({
        id: 'pos-1',
        businessId: 'b1',
        name: 'Asha',
        phone: 'x',
        phoneIndex: blindIndex('+919876543210'),
        status: 'active',
      });
      return original(args);
    };
    const out = await importCustomers(
      db,
      'b1',
      [{ name: 'Asha', phoneE164: '+919876543210' }],
      actor,
    );
    expect(out.created).toBe(0);
    expect(out.ids.get('+919876543210')).toBe('pos-1');
  });

  it('during a key rotation, a customer still on the previous index matches', async () => {
    const oldKey = randomBytes(32).toString('hex');
    process.env.BLIND_INDEX_KEY = oldKey;
    const oldIndex = blindIndex('+919876543210');
    process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');
    process.env.BLIND_INDEX_KEY_PREVIOUS = oldKey;
    process.env.BLIND_INDEX_KEY_VERSION = '2';
    const rows: Row[] = [
      {
        id: 'old-1',
        businessId: 'b1',
        name: 'Asha',
        phone: 'x',
        phoneIndex: oldIndex,
        status: 'active',
      },
    ];
    const ids = await customerIdsByPhone(fakePrisma(rows) as never, 'b1', [
      '+919876543210',
    ]);
    expect(ids.get('+919876543210')).toBe('old-1');
  });

  it('with no key (dev): matches the plaintext E.164 column; never another business', async () => {
    delete process.env.BLIND_INDEX_KEY;
    delete process.env.FIELD_ENCRYPTION_KEY;
    const rows: Row[] = [
      {
        id: 'c1',
        businessId: 'b1',
        name: 'A',
        phone: '+919876543210',
        phoneIndex: null,
        status: 'active',
      },
      {
        id: 'c2',
        businessId: 'b2',
        name: 'B',
        phone: '+919876543211',
        phoneIndex: null,
        status: 'active',
      },
      {
        id: 'c3',
        businessId: 'b1',
        name: 'C',
        phone: '+919876543212',
        phoneIndex: null,
        status: 'merged',
      },
    ];
    const ids = await customerIdsByPhone(fakePrisma(rows) as never, 'b1', [
      '+919876543210',
      '+919876543211',
      '+919876543212',
    ]);
    expect([...ids]).toEqual([['+919876543210', 'c1']]);
  });
});
