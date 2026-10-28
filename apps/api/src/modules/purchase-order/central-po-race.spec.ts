/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  ABC_L1,
  PARTNERS,
  actor,
  allocTriples,
  closedShort50,
  refuseB,
  requestedTotal,
  run,
  setup,
  short50,
  statuses,
} from '../../../test/helpers/fake-central-po-env';

/**
 * RX-51 central buying: the money-path review's regressions for runs —
 * interleaved and concurrent attempts, a lease taken over mid-run, the
 * under-lock backstop, a closed line's short settlement and a non-partner in
 * a short split. Nothing is ever sent past what was received. The fake is
 * `test/helpers/fake-central-po-env.ts`.
 */

describe('CentralPoService (RX-51)', () => {
  describe('money-path review regressions', () => {
    it('retrying key K after an interleaved K2 run (short receipt) never requests more than was received', async () => {
      const refuse = refuseB();
      const env = setup({ allocs: ABC_L1(), refuse, items: [short50()] });
      // K: A 15, C 25 created, B refused.
      await run(env, 'K');
      delete refuse.B;
      // K2: the 10 left split over wants 15/20/25 → 3/3/4.
      const k2 = await run(env, 'K2');
      expect(statuses(k2.results)).toEqual([
        ['A', 'created'],
        ['B', 'created'],
        ['C', 'created'],
      ]);
      expect(requestedTotal(env)).toBe(50);
      env.transferService.create.mockClear();
      // Retrying K now: nothing left; A and C replay, B gets nothing.
      const retry = await run(env, 'K');
      expect(statuses(retry.results)).toEqual([
        ['A', 'replayed'],
        ['C', 'replayed'],
      ]);
      expect(env.transferService.create).not.toHaveBeenCalled();
      expect(requestedTotal(env)).toBe(50);
    });

    it('two concurrent attempts with the same key: the second is 409 PO_ALLOCATION_BUSY', async () => {
      let second: unknown = 'not run';
      const env = setup({
        allocs: ABC_L1(),
        beforeInTx: async (_dto, h) => {
          if (second !== 'not run') return;
          second = await h.service
            .createTransfers('wh', 'po-1', 'K', actor)
            .catch((e: unknown) => e);
        },
      });
      const first = await run(env, 'K');
      expect(second).toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_BUSY' },
      });
      expect(first.results.map((r) => r.status)).toEqual([
        'created',
        'created',
        'created',
      ]);
      // One transfer per branch: the second attempt joined nothing.
      expect(env.transferService.create).toHaveBeenCalledTimes(3);
      expect(env.tokens).toHaveLength(1);
      expect(env.po.allocationLeaseKey).toBeNull();
    });

    it('a lease taken over mid-run: that attempt’s branches fail PO_ALLOCATION_BUSY with no link row; the new holder keeps its lease', async () => {
      const other = 'ffffffffffffffff:000000000000';
      const env = setup({
        allocs: ABC_L1(),
        beforeInTx: (dto, h) => {
          if (dto.toBusinessId === 'A') h.po.allocationLeaseKey = other;
        },
      });
      const { results } = await run(env, 'K');
      expect(results.map((r) => [r.businessId, r.status, r.code])).toEqual([
        ['A', 'failed', 'PO_ALLOCATION_BUSY'],
        ['B', 'failed', 'PO_ALLOCATION_BUSY'],
        ['C', 'failed', 'PO_ALLOCATION_BUSY'],
      ]);
      expect(
        env.transferTx.purchaseOrderTransfer.create,
      ).not.toHaveBeenCalled();
      expect(env.transfers).toHaveLength(0); // each rolled back
      // Our release clears only our token: the other attempt's lease stays.
      expect(env.po.allocationLeaseKey).toBe(other);
    });

    it('backstop: a planned quantity above what is available under the lock fails BUSY, nothing over-sent', async () => {
      const env = setup({
        allocs: ABC_L1(),
        items: [short50()],
        // While A's transfer is being made, another run's 45 for C commits.
        beforeInTx: (dto, h) => {
          const k2Committed = h.links.some((l) => l.runKey === 'K2');
          if (dto.toBusinessId !== 'A' || k2Committed) return;
          h.addTransfer({
            id: 't-k2',
            toBusinessId: 'C',
            status: 'approved',
            runKey: 'K2',
            lines: [{ itemId: 'L1', requested: 45 }],
          });
        },
      });
      const { results } = await run(env, 'K');
      expect(results[0]).toMatchObject({
        businessId: 'A',
        status: 'failed',
        code: 'PO_ALLOCATION_BUSY',
      });
      expect(
        env.links.filter((l) => l.runKey === 'K').map((l) => l.toBusinessId),
      ).toEqual([]);
      expect(requestedTotal(env)).toBeLessThanOrEqual(50);
    });

    it('a closed line whose last goods were already sent: createTransfers settles the short, returns [] (no 409), state sent', async () => {
      const env = setup({
        allocs: ABC_L1(),
        items: [closedShort50()],
        transfers: [
          {
            id: 't-A',
            toBusinessId: 'A',
            status: 'approved',
            lines: [{ itemId: 'L1', requested: 15 }],
          },
          {
            id: 't-B',
            toBusinessId: 'B',
            status: 'in_transit',
            lines: [{ itemId: 'L1', requested: 10, sent: 10 }],
          },
          {
            id: 't-C',
            toBusinessId: 'C',
            status: 'approved',
            lines: [{ itemId: 'L1', requested: 25 }],
          },
        ],
      });
      const before = await env.service.view('wh', 'po-1');
      expect(before).toMatchObject({
        state: 'partly_sent',
        canCreateTransfers: true,
      });

      const { results, allocation } = await run(env, 'K');
      expect(results).toEqual([]);
      expect(env.transferService.create).not.toHaveBeenCalled();
      expect(allocation.state).toBe('sent');
      expect(allocation.canCreateTransfers).toBe(false);
      expect(allocTriples(env)).toEqual([
        ['A', '15', '15'],
        ['B', '10', '10'],
        ['C', '25', '25'],
      ]);
      // Settled once: a second press has nothing to do.
      await expect(run(env, 'K2')).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_NOTHING_TO_SEND' },
      });
      expect(env.po.allocationLeaseKey).toBeNull();
    });

    it('a non-partner in a short split: live branches get exactly the preview’s sendNow, the other is failed', async () => {
      const env = setup({
        allocs: ABC_L1(),
        partners: PARTNERS.filter((p) => p.id !== 'C'),
        items: [{ ...short50(), receivedBase: 40 }],
      });
      const preview = await env.service.view('wh', 'po-1');
      const sendNow = new Map(
        preview.lines[0].cells.map((c) => [c.businessId, Number(c.sendNow)]),
      );
      // 40 over the live wants 30/20 → 24/16 (C is out of the split).
      expect([...sendNow]).toEqual([
        ['A', 24],
        ['B', 16],
        ['C', 0],
      ]);
      const { results } = await run(env, 'K');
      const sent = new Map(
        (env.transferService.create.mock.calls as any[]).map((c) => [
          c[1].toBusinessId,
          c[1].lines[0].qty,
        ]),
      );
      expect(sent.get('A')).toBe(sendNow.get('A'));
      expect(sent.get('B')).toBe(sendNow.get('B'));
      expect(sent.has('C')).toBe(false);
      expect(results.find((r) => r.businessId === 'C')).toMatchObject({
        status: 'failed',
        code: 'TRANSFER_PARTNER_NOT_FOUND',
      });
    });
  });
});
