/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  ABC_L1,
  PARTNERS,
  refuseB,
  requestedTotal,
  run,
  setup,
  short50,
  statuses,
} from '../../../test/helpers/fake-central-po-env';

/**
 * RX-51 central buying: branches that fail in a run, and retries.
 *
 * - A branch the transfer service refuses (or that is no longer a partner)
 *   is reported, not fatal.
 * - **Idempotency**: a retried run replays the branches it already made and
 *   creates only the rest, with the same per-branch transfer key.
 *
 * The fake is `test/helpers/fake-central-po-env.ts`.
 */

describe('CentralPoService (RX-51)', () => {
  describe('createTransfers', () => {
    it('a stock link that changed since receipt: 409 PO_ALLOCATION_STOCK_LINK_CHANGED for that branch, no link row', async () => {
      const env = setup({
        allocs: [
          {
            purchaseOrderItemId: 'L1',
            toBusinessId: 'A',
            qtyBase: 30,
            sortOrder: 0,
          },
          {
            purchaseOrderItemId: 'L2',
            toBusinessId: 'B',
            qtyBase: 5,
            sortOrder: 1,
          },
        ],
        stockLink: { 'cat-1': 'inv-OTHER' },
      });
      const { results } = await run(env);
      expect(results).toEqual([
        expect.objectContaining({
          businessId: 'A',
          status: 'failed',
          transferId: null,
          code: 'PO_ALLOCATION_STOCK_LINK_CHANGED',
        }),
        expect.objectContaining({ businessId: 'B', status: 'created' }),
      ]);
      const linked = env.transferTx.purchaseOrderTransfer.create.mock.calls.map(
        (c: any[]) => c[0].data.toBusinessId,
      );
      expect(linked).toEqual(['B']);
      // The rejected transfer was rolled back with its link row.
      expect(env.transfers.filter((t) => t.toBusinessId === 'A')).toHaveLength(
        0,
      );
    });

    it('a branch the transfer service refuses is reported failed with its code; the others go', async () => {
      const env = setup({
        allocs: ABC_L1(),
        refuse: refuseB('Branch B has no GSTIN.'),
      });
      const { results } = await run(env);
      expect(results.map((r) => [r.businessId, r.status, r.code])).toEqual([
        ['A', 'created', null],
        ['B', 'failed', 'TRANSFER_NEEDS_GSTIN'],
        ['C', 'created', null],
      ]);
      expect(results[1]).toMatchObject({
        name: 'Branch B',
        transferId: null,
        message: 'Branch B has no GSTIN.',
      });
      const audit = env.prisma.auditLog.create.mock.calls
        .map((c: any[]) => c[0].data)
        .find((d: any) => d.action === 'purchase_order.allocation_transfers');
      expect(audit.details.failed).toEqual(['B']);
      expect(audit.details.created).toHaveLength(2);
    });

    it('a branch no longer a partner is reported failed (TRANSFER_PARTNER_NOT_FOUND), never sent', async () => {
      const env = setup({
        allocs: ABC_L1(),
        partners: PARTNERS.filter((p) => p.id !== 'C'),
      });
      const { results } = await run(env);
      expect(results.find((r) => r.businessId === 'C')).toMatchObject({
        status: 'failed',
        code: 'TRANSFER_PARTNER_NOT_FOUND',
      });
      expect(
        env.transferService.create.mock.calls.map(
          (c: any[]) => c[1].toBusinessId,
        ),
      ).toEqual(['A', 'B']);
    });

    it('a retried run replays the branches it made; the rest are planned from what is still unsent', async () => {
      const refuse = refuseB();
      const env = setup({ allocs: ABC_L1(), refuse });
      const first = await run(env);
      const keyB = (env.transferService.create.mock.calls as any[]).find(
        (c) => c[1].toBusinessId === 'B',
      )[1].idempotencyKey;
      delete refuse.B; // the GSTIN was fixed
      env.transferService.create.mockClear();

      const second = await run(env);
      expect(statuses(second.results)).toEqual([
        ['A', 'replayed'],
        ['B', 'created'],
        ['C', 'replayed'],
      ]);
      expect(second.results[0].transferId).toBe(first.results[0].transferId);
      expect(second.results[2].transferId).toBe(first.results[2].transferId);
      // Only B was created now, with the same per-branch key; fully received,
      // so B gets its whole allocation.
      expect(env.transferService.create).toHaveBeenCalledTimes(1);
      const [, dto] = env.transferService.create.mock.calls[0] as any[];
      expect(dto).toMatchObject({ toBusinessId: 'B', idempotencyKey: keyB });
      expect(dto.lines[0].qty).toBe(20);
    });

    it('a short retry counts its own earlier transfers: B gets its share of what is left, never the first plan again', async () => {
      const refuse = refuseB();
      const env = setup({ allocs: ABC_L1(), refuse, items: [short50()] });
      await run(env);
      // A 15 and C 25 went; 10 of the 50 received are left.
      delete refuse.B;
      env.transferService.create.mockClear();
      await run(env);
      expect(env.transferService.create).toHaveBeenCalledTimes(1);
      const [, dto] = env.transferService.create.mock.calls[0] as any[];
      expect(dto.toBusinessId).toBe('B');
      // 10 over wants 15/20/25 → 3/3/4 (A's 3 and C's 4 wait: replayed).
      expect(dto.lines[0].qty).toBe(3);
      expect(requestedTotal(env)).toBeLessThanOrEqual(50);
    });
  });
});
