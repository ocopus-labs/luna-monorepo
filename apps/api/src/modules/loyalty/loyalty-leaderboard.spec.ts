import 'reflect-metadata';
import { LoyaltyService } from './loyalty.service';

/**
 * BE-CUS-11: the leaderboard returned `customer.phone` raw — AES-GCM
 * ciphertext with encryption on, a plaintext number without it — in REST and
 * the MCP tool. It now carries name, tier and points only.
 */
describe('LoyaltyService.getLeaderboard (BE-CUS-11)', () => {
  const storedCustomer = {
    id: 'c-1',
    name: 'Priya Shah',
    phone: 'aXY=:dGFn:Y2lwaGVy', // iv:tag:ciphertext, as stored
    email: 'ZW1haWw=:dGFn:Y2lwaGVy',
  };

  function serviceWith() {
    const findMany = jest.fn(
      (args: {
        where: Record<string, unknown>;
        include: { customer: { select: Record<string, boolean> } };
      }) => {
        // Apply the select the way Prisma would, so a selected phone leaks.
        const select = args.include.customer.select;
        const customer = Object.fromEntries(
          Object.entries(storedCustomer).filter(([k]) => select[k]),
        );
        return Promise.resolve([
          {
            restaurantId: 'r-1',
            customerId: 'c-1',
            points: 420,
            lifetimePoints: 1300,
            tier: 'gold',
            customer,
          },
        ]);
      },
    );
    const prisma = { loyaltyAccount: { findMany } };
    return {
      findMany,
      service: new LoyaltyService(prisma as never),
    };
  }

  it('returns name, tier and points, and never selects the phone', async () => {
    const { service, findMany } = serviceWith();
    const rows = await service.getLeaderboard('r-1', 5);

    expect(rows).toEqual([
      {
        customerId: 'c-1',
        customerName: 'Priya Shah',
        points: 420,
        lifetimePoints: 1300,
        tier: 'gold',
      },
    ]);
    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({ restaurantId: 'r-1' });
    expect(args.include.customer.select).not.toHaveProperty('phone');
    expect(args.include.customer.select).not.toHaveProperty('email');
    expect(JSON.stringify(rows)).not.toContain(storedCustomer.phone);
  });
});
