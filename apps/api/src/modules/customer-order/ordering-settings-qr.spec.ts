import { CustomerOrderController } from './customer-order.controller';

/**
 * CQ-22 (R-17): turning QR ordering on creates the tables' missing QR codes
 * in the same save (the "Create missing" button stays for tables added later).
 */
describe('CustomerOrderController.updateOrderingSettings (CQ-22)', () => {
  const session = { user: { id: 'u-1' } } as never;
  function setup(selfOrderEnabled: boolean) {
    const service = {
      updateOrderingSettings: jest
        .fn()
        .mockResolvedValue({ selfOrderEnabled, version: 2 }),
    };
    const qr = {
      generateAllTableQrs: jest
        .fn()
        .mockResolvedValue({ count: 3, created: 3, total: 5 }),
    };
    const controller = new CustomerOrderController(
      service as never,
      qr as never,
    );
    return { controller, qr };
  }

  it('turning it on creates the missing codes and says how many', async () => {
    const { controller, qr } = setup(true);
    const res = await controller.updateOrderingSettings(
      'b-1',
      { selfOrderEnabled: true },
      session,
    );
    expect(qr.generateAllTableQrs).toHaveBeenCalledWith('b-1');
    expect(res).toMatchObject({ qrCodesCreated: 3 });
  });

  it('any other save creates nothing', async () => {
    for (const [dto, on] of [
      [{ selfOrderEnabled: false }, false],
      [{ qrRequireSeated: true }, true],
    ] as const) {
      const { controller, qr } = setup(on);
      const res = await controller.updateOrderingSettings('b-1', dto, session);
      expect(qr.generateAllTableQrs).not.toHaveBeenCalled();
      expect(res).not.toHaveProperty('qrCodesCreated');
    }
  });
});
