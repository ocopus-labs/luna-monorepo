/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  ABC_L1,
  actor,
  allocOf,
  edit,
  setup,
} from '../../../test/helpers/fake-central-po-env';

/**
 * RX-51 central buying: editing a warehouse PO's allocation. Never above
 * what was ordered, never below what already left for a branch; lowering
 * below a pending transfer cancels it first. The fake is
 * `test/helpers/fake-central-po-env.ts`.
 */

const ABC_EDIT: Array<[string, string, number]> = [
  ['L1', 'A', 30],
  ['L1', 'B', 5],
  ['L1', 'C', 50],
];

describe('CentralPoService (RX-51)', () => {
  describe('setAllocations', () => {
    it('more than the line ordered: 422 PO_ALLOCATION_INVALID (over_ordered), nothing written', async () => {
      const env = setup();
      await expect(
        edit(env, [
          ['L2', 'A', 6],
          ['L2', 'B', 5],
        ]),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          code: 'PO_ALLOCATION_INVALID',
          details: { purchaseOrderItemId: 'L2', reason: 'over_ordered' },
        },
      });
      expect(env.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('a branch that is not a transfer partner (or the warehouse itself): 422', async () => {
      const env = setup();
      for (const b of ['Z', 'wh']) {
        await expect(edit(env, [['L1', b, 5]])).rejects.toMatchObject({
          status: 422,
          response: {
            code: 'PO_ALLOCATION_INVALID',
            details: { reason: 'branch' },
          },
        });
      }
      expect(env.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('replaces the allocation inside the transaction, in listing order', async () => {
      const env = setup({ allocs: ABC_L1() });
      await edit(env, [
        ['L1', 'C', 40],
        ['L1', 'A', 30],
      ]);
      expect(env.tx.purchaseOrderAllocation.deleteMany).toHaveBeenCalledWith({
        where: { businessId: 'wh', purchaseOrderId: 'po-1' },
      });
      expect(
        env
          .allocs()
          .map((a) => [a.toBusinessId, a.qtyBase.toString(), a.sortOrder]),
      ).toEqual([
        ['C', '40', 0],
        ['A', '30', 1],
      ]);
    });

    it('never below what already left for a branch: 409 PO_ALLOCATION_BELOW_SENT', async () => {
      const env = setup({
        allocs: ABC_L1(),
        transfers: [
          {
            id: 't-A',
            toBusinessId: 'A',
            status: 'in_transit',
            lines: [{ itemId: 'L1', requested: 30, sent: 20 }],
          },
        ],
      });
      await expect(
        edit(env, [
          ['L1', 'A', 10],
          ['L1', 'B', 20],
          ['L1', 'C', 50],
        ]),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'PO_ALLOCATION_BELOW_SENT',
          details: {
            purchaseOrderItemId: 'L1',
            businessId: 'A',
            sentBase: '20.000',
          },
        },
      });
      expect(env.transferService.cancel).not.toHaveBeenCalled();
      expect(env.prisma.$transaction).not.toHaveBeenCalled();
      // Down to exactly the dispatched quantity is fine.
      await edit(env, [['L1', 'A', 20]], 'k2');
      expect(allocOf(env, 'L1', 'A').qtyBase.toString()).toBe('20');
    });

    it('lowering below a pending (approved) transfer cancels that transfer first', async () => {
      const env = setup({
        allocs: ABC_L1(),
        transfers: [
          {
            id: 't-B',
            toBusinessId: 'B',
            status: 'approved',
            lines: [{ itemId: 'L1', requested: 20 }],
          },
          {
            id: 't-C',
            toBusinessId: 'C',
            status: 'approved',
            lines: [{ itemId: 'L1', requested: 50 }],
          },
        ],
      });
      await edit(env, ABC_EDIT, 'edit-9');
      expect(env.transferService.cancel).toHaveBeenCalledTimes(1);
      const [biz, id, dto, who] = env.transferService.cancel.mock
        .calls[0] as any[];
      expect(biz).toBe('wh');
      expect(id).toBe('t-B');
      expect(dto.idempotencyKey).toMatch(/^rx51-edit:[0-9a-f]{16}:t-B$/);
      expect(who).toBe(actor);
      expect(allocOf(env, 'L1', 'B').qtyBase.toString()).toBe('5');
      // C (unchanged) keeps its transfer.
      expect(env.transfers.find((t) => t.id === 't-C').status).toBe('approved');
      const audit = env.tx.auditLog.create.mock.calls.at(-1)[0];
      expect(audit.data.details.cancelledTransfers).toEqual(['t-B']);
    });
  });

  describe('money-path review regressions', () => {
    it('an edit racing a completed run sees the fresh pending transfer (read after the lease) and cancels it', async () => {
      let raced = false;
      const env = setup({
        allocs: ABC_L1(),
        // A run finishes between the edit's first read and its lease.
        onAcquire: (h) => {
          if (raced) return;
          raced = true;
          h.addTransfer({
            id: 't-race',
            toBusinessId: 'B',
            status: 'approved',
            runKey: 'K',
            lines: [{ itemId: 'L1', requested: 20 }],
          });
        },
      });
      await edit(env, ABC_EDIT, 'edit-1');
      expect(raced).toBe(true);
      expect(env.transferService.cancel).toHaveBeenCalledTimes(1);
      expect(env.transferService.cancel.mock.calls[0][1]).toBe('t-race');
      expect(allocOf(env, 'L1', 'B').qtyBase.toString()).toBe('5');
      // The edit held the lease and gave it back.
      expect(env.tokens).toHaveLength(1);
      expect(env.po.allocationLeaseKey).toBeNull();
    });

    it('an edit while a run holds the lease is 409 PO_ALLOCATION_BUSY', async () => {
      const env = setup({
        allocs: ABC_L1(),
        lease: { key: 'aaaa:bbbb', until: new Date(Date.now() + 60_000) },
      });
      await expect(edit(env, [['L1', 'A', 1]], 'e')).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_BUSY' },
      });
      expect(
        env.prisma.purchaseOrderAllocation.deleteMany,
      ).not.toHaveBeenCalled();
    });
  });
});
