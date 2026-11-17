jest.mock('./entitlement', () => ({ resolveEntitlement: jest.fn() }));

import { ConflictException } from '@nestjs/common';
import { resolveEntitlement } from './entitlement';
import {
  assertKdsScreenLimit,
  checkKdsScreenLimitIn,
  kdsScreenLimitRefusal,
} from './kds-screen-limit';

/**
 * Pricing v4 (DECISIONS #5): one kitchen screen (active kitchen station) on
 * Starter, unlimited from Growth, a `tier:` grant lends its tier's limit.
 */
const entitled = (tier: string, grants: string[] = []) =>
  (resolveEntitlement as jest.Mock).mockResolvedValue({ tier, grants });

const db = (active: number) => {
  const count = jest.fn().mockResolvedValue(active);
  return { db: { kitchenStation: { count } } as never, count };
};

describe('kitchen screen limit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('Starter: the first screen fits, the second is refused', async () => {
    entitled('STARTER');
    expect(await checkKdsScreenLimitIn(db(0).db, 'b-1')).toEqual({
      allowed: true,
      used: 0,
      limit: 1,
    });
    const err: unknown = await assertKdsScreenLimit(db(1).db, 'b-1').catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'KDS_SCREEN_LIMIT',
      details: { used: 1, limit: 1 },
    });
  });

  it('Growth and up: unlimited', async () => {
    entitled('GROWTH');
    await expect(
      assertKdsScreenLimit(db(12).db, 'b-1'),
    ).resolves.toBeUndefined();
  });

  it('a tier:PRO comp on Starter lends Pro’s unlimited screens', async () => {
    entitled('STARTER', ['tier:PRO']);
    await expect(
      assertKdsScreenLimit(db(3).db, 'b-1'),
    ).resolves.toBeUndefined();
  });

  it('counts only this business’s active stations', async () => {
    entitled('STARTER');
    const { db: d, count } = db(0);
    await checkKdsScreenLimitIn(d, 'b-1');
    expect(count).toHaveBeenCalledWith({
      where: { businessId: 'b-1', isActive: true },
    });
  });

  it('refuses an empty business id instead of counting every tenant', async () => {
    await expect(checkKdsScreenLimitIn(db(0).db, '')).rejects.toThrow(
      'needs a business id',
    );
  });

  it('the refusal message is singular for one screen', () => {
    const r = kdsScreenLimitRefusal({ allowed: false, used: 1, limit: 1 });
    expect((r.getResponse() as { message: string }).message).toContain(
      'runs 1 kitchen screen and its plan includes 1',
    );
  });
});
