import { Logger } from '@nestjs/common';
import { backfillCustomerPhoneIndex } from './customer-phone-backfill';
import {
  blindIndex,
  decryptField,
  encryptField,
  isCiphertextEnvelope,
} from './field-encryption';

/**
 * The phone-index backfill (customers-brief §6.9, BE-CUS-14). Legacy rows were
 * written with the raw typed phone and no index, so they are never found by a
 * lookup. After the backfill a legacy `9876543210` row carries the E.164
 * ciphertext, the E.164 index and the last four; a dry run writes nothing; an
 * unparseable phone is flagged for review; a collision is left for the merge
 * queue; and the report holds counts only.
 */

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const E164 = '+919876543210';

interface Row {
  id: string;
  restaurantId: string;
  phone: string;
  phoneIndex: string | null;
  phoneLast4: string | null;
  phoneNeedsReview: boolean;
}

/** A paged `findMany` over `rows` (id > cursor, take), and a holder lookup. */
function makeDb(
  rows: Row[],
  holders: Array<{ restaurantId: string; phoneIndex: string; id: string }> = [],
) {
  return {
    customer: {
      findMany: jest.fn(
        ({ where, take }: { where: { id?: { gt: string } }; take: number }) => {
          const after = where.id?.gt;
          return Promise.resolve(
            rows.filter((r) => !after || r.id > after).slice(0, take),
          );
        },
      ),
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: {
            restaurantId: string;
            phoneIndex: string;
            id: { not: string };
          };
        }) =>
          Promise.resolve(
            holders.find(
              (h) =>
                h.restaurantId === where.restaurantId &&
                h.phoneIndex === where.phoneIndex &&
                h.id !== where.id.not,
            ) ?? null,
          ),
      ),
      update: jest.fn().mockResolvedValue({}),
    },
  };
}

const row = (over: Partial<Row>): Row => ({
  id: 'c-1',
  restaurantId: 'r-1',
  phone: '9876543210',
  phoneIndex: null,
  phoneLast4: null,
  phoneNeedsReview: false,
  ...over,
});

describe('backfillCustomerPhoneIndex (keys ON)', () => {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.BLIND_INDEX_KEY = TEST_INDEX_KEY;
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it.each([
    ['plaintext', () => '9876543210'],
    ['encrypted', () => encryptField('9876543210')],
  ])(
    'a legacy %s 9876543210 row → E.164 ciphertext + index + last4',
    async (_label, phone) => {
      const db = makeDb([row({ phone: phone() })]);

      const report = await backfillCustomerPhoneIndex(db as never);

      expect(report).toMatchObject({
        scanned: 1,
        updated: 1,
        alreadyClean: 0,
        needsReview: 0,
        duplicates: 0,
      });
      expect(db.customer.update).toHaveBeenCalledTimes(1);
      const { where, data } = db.customer.update.mock.calls[0][0] as {
        where: { id: string };
        data: Record<string, unknown>;
      };
      expect(where).toEqual({ id: 'c-1' });
      expect(isCiphertextEnvelope(data.phone as string)).toBe(true);
      expect(decryptField(data.phone as string)).toBe(E164);
      // Now findable by the same key every lookup computes.
      expect(data.phoneIndex).toBe(blindIndex(E164));
      expect(data.phoneLast4).toBe('3210');
      expect(data.phoneNeedsReview).toBe(false);
    },
  );

  it('a dry run counts the same but writes nothing', async () => {
    const db = makeDb([row({ id: 'c-1' }), row({ id: 'c-2', phone: '12ab' })]);

    const report = await backfillCustomerPhoneIndex(db as never, {
      dryRun: true,
    });

    expect(report).toMatchObject({ scanned: 2, updated: 1, needsReview: 1 });
    expect(db.customer.update).not.toHaveBeenCalled();
  });

  it('an unparseable phone is flagged phoneNeedsReview and kept as-is', async () => {
    const db = makeDb([row({ phone: '12ab' })]);

    const report = await backfillCustomerPhoneIndex(db as never);

    expect(report).toMatchObject({ needsReview: 1, updated: 0 });
    expect(db.customer.update).toHaveBeenCalledWith({
      where: { id: 'c-1' },
      data: { phoneNeedsReview: true, phoneLast4: null },
    });
    const data = (db.customer.update.mock.calls[0][0] as { data: object }).data;
    expect(data).not.toHaveProperty('phone');
    expect(data).not.toHaveProperty('phoneIndex');
  });

  it('a collision with another row of the same business → duplicates, flagged with last 4, never indexed', async () => {
    const db = makeDb(
      [row({ id: 'c-2' })],
      [{ id: 'c-1', restaurantId: 'r-1', phoneIndex: blindIndex(E164) }],
    );

    const report = await backfillCustomerPhoneIndex(db as never);

    expect(report).toMatchObject({ duplicates: 1, updated: 0 });
    expect(db.customer.findFirst).toHaveBeenCalledWith({
      where: {
        restaurantId: 'r-1',
        phoneIndex: blindIndex(E164),
        id: { not: 'c-2' },
      },
      select: { id: true },
    });
    expect(db.customer.update).toHaveBeenCalledWith({
      where: { id: 'c-2' },
      data: { phoneLast4: '3210', phoneNeedsReview: true },
    });
  });

  it('the same phone in another business is not a collision', async () => {
    const db = makeDb(
      [row({ id: 'c-2', restaurantId: 'r-2' })],
      [{ id: 'c-1', restaurantId: 'r-1', phoneIndex: blindIndex(E164) }],
    );
    const report = await backfillCustomerPhoneIndex(db as never);
    expect(report).toMatchObject({ duplicates: 0, updated: 1 });
  });

  it('a clean row is left alone', async () => {
    const db = makeDb([
      row({
        phone: encryptField(E164),
        phoneIndex: blindIndex(E164),
        phoneLast4: '3210',
      }),
    ]);

    const report = await backfillCustomerPhoneIndex(db as never);

    expect(report).toMatchObject({ scanned: 1, alreadyClean: 1, updated: 0 });
    expect(db.customer.update).not.toHaveBeenCalled();
    expect(db.customer.findFirst).not.toHaveBeenCalled();
  });

  it('a ciphertext that will not decrypt is counted, never written', async () => {
    const otherKeyCt = (() => {
      process.env.FIELD_ENCRYPTION_KEY = 'fedcba9876543210'.repeat(4);
      const ct = encryptField(E164);
      process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
      return ct;
    })();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const db = makeDb([row({ phone: otherKeyCt })]);

    const report = await backfillCustomerPhoneIndex(db as never);

    expect(report).toMatchObject({ decryptFailed: 1, updated: 0 });
    expect(db.customer.update).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('pages by id across batches, only over live rows, and reports counts only', async () => {
    const db = makeDb([
      row({ id: 'c-1' }),
      row({ id: 'c-2', phone: '+91 98765 43211' }),
      row({ id: 'c-3', phone: '098765 43212' }),
    ]);

    const report = await backfillCustomerPhoneIndex(db as never, {
      batchSize: 2,
    });

    expect(report.scanned).toBe(3);
    expect(report.updated).toBe(3);
    expect(report.lastId).toBe('c-3');
    const wheres = db.customer.findMany.mock.calls.map(
      (c) => (c[0] as { where: object }).where,
    );
    expect(wheres[0]).toEqual({ status: { in: ['active', 'inactive'] } });
    expect(wheres[1]).toEqual({
      status: { in: ['active', 'inactive'] },
      id: { gt: 'c-2' },
    });

    // Counts and the resume cursor; never a phone, an index or a ciphertext.
    expect(Object.keys(report).sort()).toEqual(
      [
        'alreadyClean',
        'decryptFailed',
        'duplicates',
        'lastId',
        'needsReview',
        'scanned',
        'updated',
      ].sort(),
    );
    expect(JSON.stringify(report)).not.toMatch(/9876|\+91/);
  });
});
