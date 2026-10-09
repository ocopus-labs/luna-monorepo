import { BadRequestException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PHONE_TEST_VECTORS } from '@ocopus/domain';
import {
  buildEncryptedCustomerPii,
  customerEmailWhere,
  customerPhoneWhere,
  decryptCustomerPii,
  eraseCustomerPii,
  ERASED_CUSTOMER_NAME,
  findOrCreateCustomerByPhone,
  normalizeCustomerEmail,
  phoneLast4,
  resolveCustomerPhone,
  resolveCustomerPhoneOrThrow,
} from './customer-pii';
import {
  blindIndex,
  decryptField,
  isCiphertextEnvelope,
} from './field-encryption';

/**
 * The one phone → lookup-key path (BE-CUS-12), the blind-index contract that
 * replaces the ciphertext unique (BE-CUS-14), and the shared crypto-erase used
 * by all three erasure paths (BE-CUS-13, -15).
 *
 * The suites run with the PII keys set AND unset, saving and restoring the env
 * around each, because the lookup `where` legitimately differs between the two
 * modes and both must find one customer per handset.
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4); // 64 hex chars
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const E164 = '+919876543210';
/** Three ways a cashier types one handset. */
const SAME_HANDSET = ['9876543210', '09876543210', '+91 98765 43210'];

function withKeys(on: boolean) {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeAll(() => {
    if (on) {
      process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
      process.env.BLIND_INDEX_KEY = TEST_INDEX_KEY;
    } else {
      delete process.env.FIELD_ENCRYPTION_KEY;
      delete process.env.BLIND_INDEX_KEY;
    }
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

/** The rejection of `p`, typed for assertions; fails if `p` resolves. */
const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

const p2002 = () =>
  new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
  });

/** Rebuild the tagged-template call a `$executeRaw` mock received. */
function sqlOf(call: unknown[]): Prisma.Sql {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return Prisma.sql(strings, ...(values as Prisma.Sql[]));
}

describe('phone helpers (key-independent)', () => {
  it.each(PHONE_TEST_VECTORS.map((v) => [v.input, v.e164] as const))(
    'resolveCustomerPhone(%j) → %j (shared @ocopus/domain vector)',
    (input, e164) => {
      expect(resolveCustomerPhone(input)?.e164 ?? null).toBe(e164);
    },
  );

  it('carries the last four digits of the E.164 form', () => {
    expect(resolveCustomerPhone('+91 98765 43210')?.last4).toBe('3210');
  });

  it('resolveCustomerPhoneOrThrow refuses 12ab with 400 CUSTOMER_PHONE_INVALID', () => {
    let err: unknown;
    try {
      resolveCustomerPhoneOrThrow('12ab');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as HttpException).getStatus()).toBe(400);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'CUSTOMER_PHONE_INVALID',
    });
  });

  it.each([null, undefined, '', '   '])(
    'resolveCustomerPhone(%j) is null',
    (v) => {
      expect(resolveCustomerPhone(v)).toBeNull();
    },
  );

  it('phoneLast4 takes digits only, null under four', () => {
    expect(phoneLast4('+91 98765-43210')).toBe('3210');
    expect(phoneLast4('12a')).toBeNull();
    expect(phoneLast4(null)).toBeNull();
  });

  it('normalizeCustomerEmail lowercases and trims, null when empty', () => {
    expect(normalizeCustomerEmail('  Jane@Example.COM ')).toBe(
      'jane@example.com',
    );
    expect(normalizeCustomerEmail('   ')).toBeNull();
    expect(normalizeCustomerEmail(null)).toBeNull();
  });
});

describe('customer PII — keys ON', () => {
  withKeys(true);

  it('9876543210, 09876543210 and +91 98765 43210 yield one blind index', () => {
    const resolved = SAME_HANDSET.map((p) => resolveCustomerPhone(p));
    const indexes = new Set(resolved.map((r) => r?.index));
    expect(indexes.size).toBe(1);
    expect([...indexes][0]).toBe(blindIndex(E164));
    expect([...indexes][0]).toMatch(/^[0-9a-f]{64}$/);
    for (const r of resolved) expect(r?.e164).toBe(E164);
  });

  it('customerPhoneWhere uses the blind index, never the ciphertext column', () => {
    const where = customerPhoneWhere(resolveCustomerPhoneOrThrow('9876543210'));
    expect(where).toEqual({ phoneIndex: blindIndex(E164) });
    expect(where).not.toHaveProperty('phone');
  });

  it('customerEmailWhere matches the lowercased email index', () => {
    expect(customerEmailWhere(' Jane@Example.com ')).toEqual({
      emailIndex: blindIndex('jane@example.com'),
    });
    expect(customerEmailWhere('  ')).toBeNull();
  });

  it('buildEncryptedCustomerPii encrypts, indexes E.164 and sets phoneLast4', () => {
    const data = buildEncryptedCustomerPii({
      phone: '098765 43210',
      email: ' Jane@Example.COM ',
      address: { street: '12 MG Road', city: 'Pune' },
      taxId: '27ABCDE1234F1Z5',
    });

    expect(isCiphertextEnvelope(data.phone as string)).toBe(true);
    // The stored phone is the canonical form, not what was typed.
    expect(decryptField(data.phone as string)).toBe(E164);
    expect(data.phoneIndex).toBe(blindIndex(E164));
    expect(data.phoneLast4).toBe('3210');

    // Email lowercased before both the ciphertext and the index.
    expect(decryptField(data.email as string)).toBe('jane@example.com');
    expect(data.emailIndex).toBe(blindIndex('jane@example.com'));

    expect(isCiphertextEnvelope(data.address as string)).toBe(true);
    expect(isCiphertextEnvelope(data.taxId as string)).toBe(true);

    // No plaintext anywhere in the write.
    expect(JSON.stringify(data)).not.toMatch(/9876543210|jane@|MG Road|ABCDE/i);
  });

  it('buildEncryptedCustomerPii round-trips through decryptCustomerPii', () => {
    const data = buildEncryptedCustomerPii({
      phone: E164,
      email: 'a@b.co',
      address: { city: 'Pune' },
      taxId: 'GST1',
    });
    const back = decryptCustomerPii({ id: 'c-1', ...data });
    expect(back).toMatchObject({
      phone: E164,
      email: 'a@b.co',
      address: { city: 'Pune' },
      taxId: 'GST1',
    });
  });

  it('buildEncryptedCustomerPii clears email and its index when emptied', () => {
    expect(buildEncryptedCustomerPii({ email: '' })).toEqual({
      email: null,
      emailIndex: null,
    });
  });

  it('buildEncryptedCustomerPii writes only the keys it was given (partial update)', () => {
    expect(Object.keys(buildEncryptedCustomerPii({ taxId: null }))).toEqual([
      'taxId',
    ]);
    expect(buildEncryptedCustomerPii({})).toEqual({});
  });
});

describe('customer PII — keys OFF (dev)', () => {
  withKeys(false);

  it('index is empty, so customerPhoneWhere compares plaintext E.164', () => {
    for (const typed of SAME_HANDSET) {
      const r = resolveCustomerPhoneOrThrow(typed);
      expect(r.index).toBe('');
      expect(customerPhoneWhere(r)).toEqual({ phone: E164 });
    }
  });

  it('customerEmailWhere compares the lowercased plaintext email', () => {
    expect(customerEmailWhere('Jane@Example.com')).toEqual({
      email: 'jane@example.com',
    });
  });

  it('buildEncryptedCustomerPii stores canonical plaintext with null indexes', () => {
    const data = buildEncryptedCustomerPii({
      phone: '9876543210',
      email: 'A@B.co',
    });
    expect(data).toEqual({
      phone: E164,
      phoneIndex: null,
      phoneLast4: '3210',
      email: 'a@b.co',
      emailIndex: null,
    });
  });
});

describe('eraseCustomerPii', () => {
  const exec = () => jest.fn().mockResolvedValue(3);

  it('one statement: per-row md5(id) placeholder, PII nulled, indexes and last4 cleared', async () => {
    const tx = { $executeRaw: exec() };
    const n = await eraseCustomerPii(
      tx as never,
      { restaurantId: 'r-1', customerIds: ['c-1', 'c-2'] },
      'u-9',
    );

    expect(n).toBe(3);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const q = sqlOf(tx.$executeRaw.mock.calls[0] as unknown[]);
    // Per-row, computed in SQL: two rows can never share a placeholder (the
    // BE-CUS-13 failure was one shared value for every row).
    expect(q.text).toContain(`"phone" = 'REDACTED-' || md5("id")`);
    for (const col of [
      'email',
      'tax_id',
      'address',
      'notes',
      'phone_index',
      'email_index',
      'phone_last4',
      'stripe_customer_id',
    ]) {
      expect(q.text).toMatch(new RegExp(`"${col}" = NULL`));
    }
    expect(q.text).toMatch(
      /"status" = CASE WHEN "status" = 'merged' THEN 'merged' ELSE 'erased' END/,
    );
    // Tenant-bounded.
    expect(q.text).toMatch(
      /WHERE "restaurant_id" = \$\d+ AND "id" IN \(\$\d+,\$\d+\)/,
    );
    expect(q.values).toEqual(
      expect.arrayContaining([
        ERASED_CUSTOMER_NAME,
        'u-9',
        'r-1',
        'c-1',
        'c-2',
      ]),
    );
  });

  it("restaurantIds mode bounds by the owner's businesses", async () => {
    const tx = { $executeRaw: exec() };
    await eraseCustomerPii(
      tx as never,
      { restaurantIds: ['r-1', 'r-2'] },
      null,
    );
    const q = sqlOf(tx.$executeRaw.mock.calls[0] as unknown[]);
    expect(q.text).toMatch(/WHERE "restaurant_id" IN \(\$\d+,\$\d+\)/);
    expect(q.values).toEqual(expect.arrayContaining(['r-1', 'r-2']));
  });

  it('endCustomerId mode selects every profile linked to the account', async () => {
    const tx = { $executeRaw: exec() };
    await eraseCustomerPii(tx as never, { endCustomerId: 'ec-1' }, null);
    const q = sqlOf(tx.$executeRaw.mock.calls[0] as unknown[]);
    expect(q.text).toMatch(/WHERE "end_customer_id" = \$\d+/);
    expect(q.values).toContain('ec-1');
  });

  it.each([
    [{ restaurantId: 'r-1', customerIds: [] as string[] }],
    [{ restaurantIds: [] as string[] }],
  ])('returns 0 without a statement for an empty id list (%j)', async (sel) => {
    const tx = { $executeRaw: exec() };
    expect(await eraseCustomerPii(tx as never, sel, null)).toBe(0);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('findOrCreateCustomerByPhone', () => {
  describe.each([
    ['keys ON', true],
    ['keys OFF', false],
  ])('%s', (_label, on) => {
    withKeys(on);

    const live = { in: ['active', 'inactive'] };
    const expectedWhere = () => ({
      restaurantId: 'r-1',
      ...(on ? { phoneIndex: blindIndex(E164) } : { phone: E164 }),
      status: live,
    });

    it('finds an existing live customer by the normalised key', async () => {
      const db = {
        customer: {
          findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }),
          create: jest.fn(),
        },
      };
      const found = await findOrCreateCustomerByPhone(db as never, {
        restaurantId: 'r-1',
        phone: '098765 43210',
        name: 'Asha',
        createdBy: 'qr',
      });
      expect(found).toEqual({ id: 'c-1' });
      expect(db.customer.findFirst).toHaveBeenCalledWith({
        where: expectedWhere(),
      });
      expect(db.customer.create).not.toHaveBeenCalled();
    });

    it('creates with the shared encrypted-PII shape', async () => {
      const db = {
        customer: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn(({ data }: { data: object }) =>
            Promise.resolve({ id: 'c-new', ...data }),
          ),
        },
      };
      await findOrCreateCustomerByPhone(db as never, {
        restaurantId: 'r-1',
        phone: '9876543210',
        name: 'Asha',
        createdBy: 'online',
        email: 'Asha@X.in',
      });
      const data = (
        db.customer.create.mock.calls[0][0] as { data: Record<string, unknown> }
      ).data;
      expect(data).toMatchObject({
        restaurantId: 'r-1',
        name: 'Asha',
        createdBy: 'online',
        phoneLast4: '3210',
        phoneIndex: on ? blindIndex(E164) : null,
      });
      expect(on ? decryptField(data.phone as string) : data.phone).toBe(E164);
      expect(on ? isCiphertextEnvelope(data.phone as string) : true).toBe(true);
      expect(on ? decryptField(data.email as string) : data.email).toBe(
        'asha@x.in',
      );
    });

    it('a lost create race (P2002) re-reads and returns the winner', async () => {
      const db = {
        customer: {
          findFirst: jest
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'c-winner' }),
          create: jest.fn().mockRejectedValue(p2002()),
        },
      };
      const got = await findOrCreateCustomerByPhone(db as never, {
        restaurantId: 'r-1',
        phone: '+91 98765 43210',
        name: 'Asha',
        createdBy: 'qr',
      });
      expect(got).toEqual({ id: 'c-winner' });
      expect(db.customer.findFirst).toHaveBeenNthCalledWith(2, {
        where: expectedWhere(),
      });
    });
  });

  it('P2002 with no winner rethrows the original error', async () => {
    const err = p2002();
    const db = {
      customer: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue(err),
      },
    };
    await expect(
      findOrCreateCustomerByPhone(db as never, {
        restaurantId: 'r-1',
        phone: E164,
        name: 'A',
        createdBy: 'qr',
      }),
    ).rejects.toBe(err);
  });

  it('an unparseable phone is 400 CUSTOMER_PHONE_INVALID before any query', async () => {
    const db = { customer: { findFirst: jest.fn(), create: jest.fn() } };
    const err = await rejectionOf(
      findOrCreateCustomerByPhone(db as never, {
        restaurantId: 'r-1',
        phone: '12ab',
        name: 'A',
        createdBy: 'qr',
      }),
    );
    expect(err.getStatus()).toBe(400);
    expect(err.getResponse()).toMatchObject({ code: 'CUSTOMER_PHONE_INVALID' });
    expect(db.customer.findFirst).not.toHaveBeenCalled();
  });
});
