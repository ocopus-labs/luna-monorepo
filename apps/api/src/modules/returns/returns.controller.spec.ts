import { ReturnsController } from './returns.controller';

// RX-19: the caller's business role reaches the service (the staff cap and
// refund-method rule hang on it), and STAFF are allowed on the return routes.

describe('ReturnsController (RX-19)', () => {
  it("passes the caller's business role to createReturn", async () => {
    const returns = { createReturn: jest.fn().mockResolvedValue({}) };
    const controller = new ReturnsController(returns as never, {} as never);
    await controller.createReturn(
      'b-1',
      { orderId: 'o-1', lines: [], idempotencyKey: 'k-00000001' },
      { user: { id: 'u-1' } } as never,
      {
        ip: '10.0.0.1',
        headers: { 'user-agent': 'till' },
        businessUser: { role: 'staff' },
      },
    );
    expect(returns.createReturn).toHaveBeenCalledWith(
      'b-1',
      'u-1',
      expect.objectContaining({ orderId: 'o-1' }),
      { ipAddress: '10.0.0.1', userAgent: 'till' },
      { role: 'staff' },
    );
  });

  it('a request without a membership passes no role (the service then caps it)', async () => {
    const returns = { createReturn: jest.fn().mockResolvedValue({}) };
    const controller = new ReturnsController(returns as never, {} as never);
    await controller.createReturn(
      'b-1',
      {} as never,
      { user: { id: 'u-1' } } as never,
      {
        headers: {},
      },
    );
    expect(returns.createReturn).toHaveBeenCalledWith(
      'b-1',
      'u-1',
      {},
      { ipAddress: undefined, userAgent: undefined },
      { role: undefined },
    );
  });
});
