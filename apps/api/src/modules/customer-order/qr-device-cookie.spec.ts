// BE-OO-27: the public QR routes set the first-party `qr_did` cookie when the
// request didn't bring it, and pass the device (cookie first, then the
// `x-device-id` header) to the service.
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));
// CQ-22: the controller takes QrService (QR codes on enable); not used here.
jest.mock('src/modules/qr', () => ({ QrService: class {} }));
jest.mock('./customer-order.service', () => ({
  CustomerOrderService: class CustomerOrderService {},
}));

import { CustomerOrderController } from './customer-order.controller';

function call(
  cookies: Record<string, string>,
  headers: Record<string, string>,
) {
  const service = {
    placeCustomerOrder: jest.fn(async () => ({ ok: true })),
    getPublicBusinessInfo: jest.fn(async () => ({})),
    getPublicMenu: jest.fn(async () => ({})),
  };
  const controller = new CustomerOrderController(service as never, {} as never);
  const res = { cookie: jest.fn() };
  const req = { cookies, headers };
  return { controller, service, res, req };
}

describe('qr_did device cookie', () => {
  it('mints one and sets it httpOnly / Lax / 1 year when the request has none', async () => {
    const { controller, service, res, req } = call({}, {});
    await controller.placeCustomerOrder(
      'cafe',
      {} as never,
      req as never,
      res as never,
    );
    const device = (
      service.placeCustomerOrder.mock.calls[0] as unknown[]
    )[2] as {
      id: string;
      minted: boolean;
    };
    expect(device.minted).toBe(true);
    expect(res.cookie).toHaveBeenCalledWith(
      'qr_did',
      device.id,
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 365 * 24 * 60 * 60 * 1000,
        path: '/',
      }),
    );
  });

  it('adopts the x-device-id header into the cookie', async () => {
    const { controller, service, res, req } = call(
      {},
      { 'x-device-id': 'local-uuid-aaaaaaaaaaaa' },
    );
    await controller.getPublicBusinessInfo(
      'cafe',
      req as never,
      res as never,
      '4',
      't',
    );
    expect(
      (service.getPublicBusinessInfo.mock.calls[0] as unknown[])[3],
    ).toEqual({
      id: 'local-uuid-aaaaaaaaaaaa',
      minted: false,
    });
    expect(res.cookie).toHaveBeenCalledWith(
      'qr_did',
      'local-uuid-aaaaaaaaaaaa',
      expect.any(Object),
    );
  });

  it('the cookie wins over the header and is not re-set', async () => {
    const { controller, service, res, req } = call(
      { qr_did: 'cookie-id-bbbbbbbbbbbb' },
      { 'x-device-id': 'local-uuid-aaaaaaaaaaaa' },
    );
    await controller.placeCustomerOrder(
      'cafe',
      {} as never,
      req as never,
      res as never,
    );
    expect((service.placeCustomerOrder.mock.calls[0] as unknown[])[2]).toEqual({
      id: 'cookie-id-bbbbbbbbbbbb',
      minted: false,
    });
    expect(res.cookie).not.toHaveBeenCalled();
  });
});
