/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await -- hand-built Prisma mock */
import { BillingNoticeService } from './billing-notice.service';

/**
 * §3.6 new-owner notice, shared by the admin transfer and (RX-36) the
 * self-serve franchise outlet transfer: sent only when a gateway plan the
 * previous owner pays for is set to end, once per (business, new owner).
 */
function setup(live: Record<string, unknown> | null) {
  const prisma: any = {
    business: {
      findUnique: jest.fn(async () => ({
        name: 'Masala Junction',
        slug: 'masala',
        type: 'restaurant',
      })),
    },
    subscription: { findFirst: jest.fn(async () => live) },
    user: { findUnique: jest.fn(async () => ({ email: 'new@example.test' })) },
  };
  const service = new BillingNoticeService(prisma, {} as any);
  const deliver = jest.spyOn(service, 'deliver').mockResolvedValue('sent');
  return { service, deliver };
}

const paidByOld = {
  source: 'razorpay',
  cancelAtPeriodEnd: true,
  currentPeriodEnd: new Date('2026-11-20T00:00:00Z'),
  billingUserId: 'u-old',
  plan: { displayName: 'Enterprise' },
};

describe('BillingNoticeService.notifyNewOwner', () => {
  it('asks the new owner to choose a plan before the old payer’s plan ends', async () => {
    const t = setup(paidByOld);
    await t.service.notifyNewOwner('b-1', 'u-new');
    expect(t.deliver).toHaveBeenCalledWith(
      'ownership_transfer:b-1:u-new',
      'u-new',
      'b-1',
      expect.any(Function),
    );
    const built = await (t.deliver.mock.calls[0][3] as () => Promise<any>)();
    expect(built.email).toBe('new@example.test');
    expect(built.data.subject).toBe(
      'You now own Masala Junction: choose its plan',
    );
    expect(built.data.paragraphs[0]).toContain('20 Nov 2026');
    expect(built.data.actions[0].url).toMatch(
      /\/restaurant\/masala\/settings\/billing$/,
    );
  });

  it.each([
    ['no live row', null],
    ['the new owner already pays', { ...paidByOld, billingUserId: 'u-new' }],
    ['no cancel scheduled', { ...paidByOld, cancelAtPeriodEnd: false }],
    ['not gateway billed (comp)', { ...paidByOld, source: 'comp' }],
  ])('nothing when %s', async (_n, live) => {
    const t = setup(live);
    await t.service.notifyNewOwner('b-1', 'u-new');
    expect(t.deliver).not.toHaveBeenCalled();
  });
});
