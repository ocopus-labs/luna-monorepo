/* eslint-disable @typescript-eslint/no-unsafe-member-access -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  ABC_L1,
  edit,
  expectCallScoped,
  run,
  setup,
} from '../../../test/helpers/fake-central-po-env';

/**
 * RX-51 central buying, the service half: tenant isolation, the warehouse /
 * cancelled guards and the read view. What these tests hold the service to:
 *
 * - **Tenant**: every row it reads or writes is the warehouse's own
 *   (`businessId` = the acting business); the branch is only ever the
 *   `toBusinessId` of a transfer the warehouse creates as its source.
 *
 * The fake is `test/helpers/fake-central-po-env.ts`.
 */

describe('CentralPoService (RX-51)', () => {
  describe('tenant isolation', () => {
    it('every where/data it writes is the warehouse’s; transfers are created as the warehouse', async () => {
      const env = setup();
      await edit(
        env,
        [
          ['L1', 'A', 30],
          ['L1', 'B', 20],
          ['L2', 'C', 10],
        ],
        'edit-1',
      );
      await run(env);

      expect(env.calls.length).toBeGreaterThan(0);
      env.calls.forEach(expectCallScoped);
      // The row locks name the warehouse.
      for (const v of env.rawValues) expect(v[0]).toBe('wh');
      // Never a branch's id as the tenant: the branch is only toBusinessId.
      expect(env.transferService.create).toHaveBeenCalledTimes(3);
      for (const [biz, dto] of env.transferService.create.mock.calls) {
        expect(biz).toBe('wh');
        expect(dto.fromBusinessId).toBe('wh');
        expect(['A', 'B', 'C']).toContain(dto.toBusinessId);
      }
      // Partners come from the transfer service for the warehouse only.
      for (const [b] of env.transferService.partnersOf.mock.calls) {
        expect(b).toBe('wh');
      }
    });

    it('another business’s id never loads the order (404)', async () => {
      const env = setup({ kind: 'warehouse' });
      env.prisma.business.findUnique.mockResolvedValue({
        businessKind: 'warehouse',
      });
      await expect(env.service.view('other-wh', 'po-1')).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe('guards', () => {
    it('a store (not a warehouse) can’t allocate or send: 409 PO_ALLOCATION_NOT_WAREHOUSE', async () => {
      const env = setup({ kind: 'store', allocs: ABC_L1() });
      await expect(edit(env, [['L1', 'A', 1]])).rejects.toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_NOT_WAREHOUSE' },
      });
      await expect(run(env)).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_NOT_WAREHOUSE' },
      });
      expect(env.transferService.create).not.toHaveBeenCalled();
      const v = await env.service.view('wh', 'po-1');
      expect(v).toMatchObject({ warehouse: false, editable: false, lines: [] });
    });

    it('a cancelled order: 409 PO_ALLOCATION_CLOSED for edits and runs', async () => {
      const env = setup({ status: 'cancelled', allocs: ABC_L1() });
      await expect(edit(env, [['L1', 'A', 1]])).rejects.toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_CLOSED' },
      });
      await expect(run(env)).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_CLOSED' },
      });
      expect(
        env.prisma.purchaseOrderAllocation.createMany,
      ).not.toHaveBeenCalled();
      expect(env.transferService.create).not.toHaveBeenCalled();
    });
  });

  describe('view', () => {
    it('each branch’s document (challan / invoice) comes straight from partnersOf', async () => {
      const env = setup({ allocs: ABC_L1() });
      const v = await env.service.view('wh', 'po-1');
      expect(env.transferService.partnersOf).toHaveBeenCalledWith('wh');
      expect(
        v.branches.map((b) => [b.businessId, b.document, b.available]),
      ).toEqual([
        ['A', 'challan', true],
        ['B', 'invoice', true],
        ['C', 'challan', true],
      ]);
      expect(v).toMatchObject({
        warehouse: true,
        editable: true,
        canCreateTransfers: true,
      });
      expect(v.state).toBe('allocated');
      const l1 = v.lines.find((l) => l.purchaseOrderItemId === 'L1');
      expect(l1.cells.find((c) => c.businessId === 'B')).toMatchObject({
        allocated: '20.000',
        want: '20.000',
        sendNow: '20.000',
      });
    });

    it('while a run holds the lease the order is neither editable nor runnable', async () => {
      const env = setup({
        allocs: ABC_L1(),
        lease: { key: 'run-x', until: new Date(Date.now() + 60_000) },
      });
      const v = await env.service.view('wh', 'po-1');
      expect(v).toMatchObject({ editable: false, canCreateTransfers: false });
    });
  });
});
