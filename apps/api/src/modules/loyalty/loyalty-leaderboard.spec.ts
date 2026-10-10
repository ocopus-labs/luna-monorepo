/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- hand-built Prisma mock */
import 'reflect-metadata';
import { LoyaltyService } from './loyalty.service';

/**
 * BE-CUS-11: the leaderboard returned `customer.phone` raw (AES-GCM
 * ciphertext with encryption on, a plaintext number without it) in REST and
 * the MCP tool. It now carries name, tier and points only. The tier is the
 * `loyalty_tiers` row's name (one tier model, BE-CUS-05), and erased or
 * merged customers never appear.
 */
describe('LoyaltyService.getLeaderboard (BE-CUS-11)', () => {
  const storedCustomer = {
    id: 'c-1',
    name: 'Priya Shah',
    phone: 'aXY=:dGFn:Y2lwaGVy', // iv:tag:ciphertext, as stored
    email: 'ZW1haWw=:dGFn:Y2lwaGVy',
  };

  function serviceWith(tier: { name: string } | null = { name: 'Gold' }) {
    const findMany = jest.fn(
      (args: {
        where: Record<string, unknown>;
        include: {
          customer: { select: Record<string, boolean> };
          loyaltyTier: { select: Record<string, boolean> };
        };
      }) => {
        // Apply the select the way Prisma would, so a selected phone leaks.
        const select = args.include.customer.select;
        const customer = Object.fromEntries(
          Object.entries(storedCustomer).filter(([k]) => select[k]),
        );
        return Promise.resolve([
          {
            id: 'la-1',
            restaurantId: 'r-1',
            customerId: 'c-1',
            points: 420,
            lifetimePoints: 1300,
            tierId: tier ? 't-g' : null,
            customer,
            loyaltyTier: tier,
          },
        ]);
      },
    );
    const prisma = { loyaltyAccount: { findMany } };
    return { findMany, service: new LoyaltyService(prisma as never) };
  }

  it('returns name, tier name and points, and never selects the phone or email', async () => {
    const { service, findMany } = serviceWith();
    const rows = await service.getLeaderboard('r-1', 5);

    expect(rows).toEqual([
      {
        customerId: 'c-1',
        customerName: 'Priya Shah',
        points: 420,
        lifetimePoints: 1300,
        tier: 'Gold',
      },
    ]);
    const args = findMany.mock.calls[0][0];
    expect(args.include.customer.select).not.toHaveProperty('phone');
    expect(args.include.customer.select).not.toHaveProperty('email');
    expect(args.include.loyaltyTier.select).toEqual({ name: true });
    expect(JSON.stringify(rows)).not.toContain(storedCustomer.phone);
    expect(JSON.stringify(rows)).not.toContain(storedCustomer.email);
  });

  it('is scoped to the business and leaves out erased and merged customers', async () => {
    const { service, findMany } = serviceWith();
    await service.getLeaderboard('r-1', 5);
    const args = findMany.mock.calls[0][0] as any;
    expect(args.where).toEqual({
      restaurantId: 'r-1',
      customer: { status: { notIn: ['erased', 'merged'] } },
    });
    expect(args.take).toBe(5);
    expect(args.orderBy).toEqual([{ lifetimePoints: 'desc' }, { id: 'asc' }]);
  });

  it('a member without a tier reads as tier null', async () => {
    const { service } = serviceWith(null);
    const [row] = await service.getLeaderboard('r-1', 5);
    expect(row.tier).toBeNull();
  });
});
