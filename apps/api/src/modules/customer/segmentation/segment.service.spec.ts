/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import {
  encryptField,
  isCiphertextEnvelope,
} from 'src/lib/crypto/field-encryption';
import { normalizeSegmentRules, segmentMembersSql } from './segment-sql';
import { SegmentService } from './segment.service';

/**
 * Segments (BE-CUS-11, -40, -45): typed rules with bounds, one SQL over the
 * shared net-of-refunds aggregate, tenant-scoped, and a preview that is name
 * plus masked contact only.
 */
const BIZ = '00000000-0000-4000-8000-0000000000b1';
const TEST_ENC_KEY = '0123456789abcdef'.repeat(4);

const code = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (e: any) {
    return [e.response?.code, e.response?.details?.field];
  }
};

describe('normalizeSegmentRules', () => {
  const on = { loyaltyOn: true };

  it('accepts the typed rules', () => {
    expect(
      normalizeSegmentRules(
        {
          minOrders: 5,
          minSpend: 2000.5,
          lastVisitDays: 30,
          tags: ['VIP', ' VIP '],
          status: 'active',
        },
        on,
      ),
    ).toEqual({
      minOrders: 5,
      minSpend: 2000.5,
      lastVisitDays: 30,
      tags: ['VIP'],
      status: 'active',
    });
  });

  it('refuses unknown fields instead of silently widening the audience', () => {
    expect(code(() => normalizeSegmentRules({ minOrder: 5 }, on))).toEqual([
      'SEGMENT_RULE_INVALID',
      'minOrder',
    ]);
  });

  it('enforces the CRM-FR-21 bounds with the field named', () => {
    expect(code(() => normalizeSegmentRules({ minOrders: -1 }, on))).toEqual([
      'SEGMENT_RULE_INVALID',
      'minOrders',
    ]);
    expect(code(() => normalizeSegmentRules({ minOrders: 1.5 }, on))).toEqual([
      'SEGMENT_RULE_INVALID',
      'minOrders',
    ]);
    expect(code(() => normalizeSegmentRules({ minSpend: 10.005 }, on))).toEqual(
      ['SEGMENT_RULE_INVALID', 'minSpend'],
    );
    expect(code(() => normalizeSegmentRules({ lastVisitDays: 0 }, on))).toEqual(
      ['SEGMENT_RULE_INVALID', 'lastVisitDays'],
    );
    expect(
      code(() => normalizeSegmentRules({ lastVisitDays: 3651 }, on)),
    ).toEqual(['SEGMENT_RULE_INVALID', 'lastVisitDays']);
    expect(code(() => normalizeSegmentRules({ status: 'erased' }, on))).toEqual(
      ['SEGMENT_RULE_INVALID', 'status'],
    );
    expect(
      code(() => normalizeSegmentRules({ tags: Array(21).fill('x') }, on)),
    ).toEqual(['SEGMENT_RULE_INVALID', 'tags']);
  });

  it('tier rules need loyalty on', () => {
    const tier = { tierId: '00000000-0000-4000-8000-00000000aaaa' };
    expect(normalizeSegmentRules(tier, on)).toEqual(tier);
    expect(
      code(() => normalizeSegmentRules(tier, { loyaltyOn: false })),
    ).toEqual(['SEGMENT_RULE_INVALID', 'tierId']);
  });

  it('accepts 19.99 (float noise is not "more than 2 decimals")', () => {
    expect(normalizeSegmentRules({ minSpend: 19.99 }, on)).toEqual({
      minSpend: 19.99,
    });
  });
});

describe('segmentMembersSql', () => {
  const now = new Date('2026-10-12T06:00:00Z');
  const sql = (rules: object) =>
    segmentMembersSql(BIZ, rules, { timeZone: 'Asia/Kolkata', now });

  it('is tenant-scoped on customers and on the order aggregate, and never lists erased or merged', () => {
    const q = sql({});
    expect(q.sql).toContain('c.restaurant_id = ?');
    expect(q.sql).toContain('o.restaurant_id = ?');
    expect(q.sql).toContain('c.merged_into_id IS NULL');
    expect(q.sql).toContain('c.erased_at IS NULL');
    expect(q.values.filter((v) => v === BIZ).length).toBeGreaterThanOrEqual(2);
    // Without a status rule only active customers are members.
    expect(q.values).toContain('active');
  });

  it('spend is net of refunds (the shared aggregate) and visits count completed orders', () => {
    const q = sql({ minOrders: 5, minSpend: 2000 });
    expect(q.sql).toContain('credit_note_amount');
    expect(q.sql).toContain("o.status = 'completed'");
    expect(q.sql).toContain('COALESCE(a.visits, 0) >= ?');
    expect(q.sql).toContain('COALESCE(a.spend_net, 0) >= ?');
  });

  it('lastVisitDays counts whole business-time days back from today', () => {
    const q = sql({ lastVisitDays: 30 });
    const cutoff = q.values.find((v) => v instanceof Date) as Date;
    // 30 days before 12 Oct is 12 Sep; midnight IST is 18:30 UTC on the 11th.
    expect(cutoff.toISOString()).toBe('2026-09-11T18:30:00.000Z');
  });

  it('a tier rule joins loyalty accounts in the same business', () => {
    const q = sql({ tierId: 't1' });
    expect(q.sql).toContain('la.restaurant_id = ?');
    expect(q.values).toContain('t1');
  });
});

describe('SegmentService.previewSegment', () => {
  const saved = process.env.FIELD_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = saved;
  });

  it('returns name + masked email/phone only; ciphertext never leaves', async () => {
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ members: 2n, reachable: 1n }])
      .mockResolvedValueOnce([
        {
          id: 'c1',
          name: 'Asha Rao',
          email: encryptField('asha@gmail.com'),
          phone_last4: '3210',
          consent: 'granted',
        },
        {
          id: 'c2',
          name: 'Ravi',
          email: null,
          phone_last4: '4417',
          consent: null,
        },
      ]);
    const prisma: any = {
      restaurant: {
        findUnique: jest.fn(async () => ({
          timezone: 'Asia/Kolkata',
          enabledFeatures: [],
        })),
      },
      $queryRaw: queryRaw,
    };
    const r = await new SegmentService(prisma).previewSegment(BIZ, {
      tags: ['Regular'],
    });
    expect(r).toEqual({
      count: 2,
      emailReachable: 1,
      customers: [
        {
          id: 'c1',
          name: 'Asha Rao',
          emailMasked: 'a•••@gmail.com',
          phoneMasked: '•••• 3210',
          emailConsent: 'granted',
        },
        {
          id: 'c2',
          name: 'Ravi',
          emailMasked: '',
          phoneMasked: '•••• 4417',
          emailConsent: null,
        },
      ],
    });
    const body = JSON.stringify(r);
    expect(body).not.toContain('asha@gmail.com');
    expect(
      Object.values(r.customers[0]).some((v) =>
        isCiphertextEnvelope(String(v)),
      ),
    ).toBe(false);
    // Both queries are tenant-scoped.
    for (const [q] of queryRaw.mock.calls)
      expect((q as { values: unknown[] }).values).toContain(BIZ);
  });

  it('delete is refused while a live campaign uses the segment', async () => {
    const prisma: any = {
      customerSegment: {
        findFirst: jest.fn(async () => ({ id: 's1' })),
        deleteMany: jest.fn(),
      },
      campaign: { count: jest.fn(async () => 1) },
    };
    await expect(
      new SegmentService(prisma).deleteSegment(BIZ, 's1'),
    ).rejects.toMatchObject({
      response: { code: 'SEGMENT_IN_USE' },
    });
    expect(prisma.customerSegment.deleteMany).not.toHaveBeenCalled();
  });
});
