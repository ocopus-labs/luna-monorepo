jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { BUSINESS_FEATURE_KEY } from 'src/lib/common/decorators/require-business-feature.decorator';
import { InventoryController } from './inventory.controller';

/**
 * Pricing v4 (M2): the stock screens are `simple-stock`; receiving by scan,
 * the recipe "used in" list and logging waste are full `inventory`.
 */
const meta = (handler?: keyof InventoryController) =>
  Reflect.getMetadata(
    BUSINESS_FEATURE_KEY,
    // eslint-disable-next-line @typescript-eslint/unbound-method -- read as metadata only
    handler ? InventoryController.prototype[handler] : InventoryController,
  ) as unknown;

describe('InventoryController feature gates (pricing v4)', () => {
  it('the controller is simple stock; scan-receive and used-in need inventory', () => {
    expect(meta()).toEqual(['simple-stock']);
    expect(meta('scanReceive')).toEqual(['inventory']);
    expect(meta('usedIn')).toEqual(['inventory']);
    expect(meta('postMovement')).toBeUndefined();
  });

  const controller = () => {
    const postMovement = jest.fn().mockResolvedValue({ movement: {} });
    const processStockTransaction = jest.fn().mockResolvedValue({});
    const c = new InventoryController(
      { postMovement, processStockTransaction } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { c, postMovement, processStockTransaction };
  };
  const session = { user: { id: 'u-1', name: 'Asha' } } as never;
  const req = (enabledFeatures: string[], tier: string) =>
    ({
      businessUser: { role: 'manager', business: { enabledFeatures, tier } },
      headers: {},
    }) as never;

  it('waste on simple stock only is refused before anything is written', async () => {
    const t = controller();
    await expect(
      t.c.postMovement(
        'b-1',
        'i-1',
        { kind: 'waste', quantity: 1 } as never,
        session,
        req(['simple-stock'], 'STARTER'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      t.c.processTransaction(
        'b-1',
        'i-1',
        { type: 'waste', quantity: 1 } as never,
        session,
        req(['simple-stock'], 'STARTER'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.postMovement).not.toHaveBeenCalled();
    expect(t.processStockTransaction).not.toHaveBeenCalled();
  });

  it('add and adjust stay open on simple stock; waste opens on Growth', async () => {
    const t = controller();
    await t.c.postMovement(
      'b-1',
      'i-1',
      { kind: 'adjust', quantity: 5 } as never,
      session,
      req(['simple-stock'], 'STARTER'),
    );
    await t.c.postMovement(
      'b-1',
      'i-1',
      { kind: 'waste', quantity: 1 } as never,
      session,
      req(['inventory'], 'GROWTH'),
    );
    expect(t.postMovement).toHaveBeenCalledTimes(2);
  });
});
