/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  ABC_L1,
  actor,
  allocTriples,
  closedShort50,
  createdQty,
  run,
  setup,
  short50,
} from '../../../test/helpers/fake-central-po-env';

/**
 * RX-51 central buying: "Create transfers", the lease and the plan.
 *
 * - **Money/stock path**: the quantities handed to `TransferService.create`
 *   come from the server's plan (short receipt split pro rata), never from
 *   the request; the PO↔transfer link row is written through the `tx` the
 *   transfer service passes to `inTx` (same transaction as the transfer).
 * - **Leases**: one run at a time, always released.
 *
 * The fake is `test/helpers/fake-central-po-env.ts`.
 */

describe('CentralPoService (RX-51)', () => {
  describe('createTransfers', () => {
    it('a run in progress (lease held by another key): 409 PO_ALLOCATION_BUSY', async () => {
      const until = new Date(Date.now() + 60_000);
      const env = setup({
        allocs: ABC_L1(),
        lease: { key: 'other-run', until },
      });
      await expect(run(env)).rejects.toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_BUSY' },
      });
      expect(env.transferService.create).not.toHaveBeenCalled();
      // The other run's lease is untouched.
      expect(env.po.allocationLeaseKey).toBe('other-run');
    });

    it('an expired lease is taken over', async () => {
      const env = setup({
        allocs: ABC_L1(),
        lease: { key: 'dead-run', until: new Date(Date.now() - 1000) },
      });
      const { results } = await run(env);
      expect(results.every((r) => r.status === 'created')).toBe(true);
      expect(env.po.allocationLeaseKey).toBeNull();
    });

    it('nothing received for the branches: 409 PO_ALLOCATION_NOTHING_TO_SEND; lease released', async () => {
      const env = setup({
        allocs: ABC_L1(),
        items: [{ ...short50(), receivedBase: 0 }],
      });
      await expect(run(env)).rejects.toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_NOTHING_TO_SEND' },
      });
      expect(env.transferService.create).not.toHaveBeenCalled();
      expect(env.po.allocationLeaseKey).toBeNull();
      expect(env.po.allocationLeaseUntil).toBeNull();
    });

    it('creates one transfer per branch with the planned lines, and the link row through inTx’s tx', async () => {
      const env = setup({
        allocs: [
          ...ABC_L1(),
          {
            purchaseOrderItemId: 'L2',
            toBusinessId: 'A',
            qtyBase: 4,
            sortOrder: 0,
          },
        ],
      });
      const { results } = await run(env);
      expect(results.map((r) => [r.businessId, r.status, r.lines])).toEqual([
        ['A', 'created', 2],
        ['B', 'created', 1],
        ['C', 'created', 1],
      ]);
      const [, dtoA, actorA, optsA] = env.transferService.create.mock
        .calls[0] as any[];
      expect(dtoA).toMatchObject({
        fromBusinessId: 'wh',
        toBusinessId: 'A',
        note: 'From PO PO-0001',
        lines: [
          // A catalog line goes by its catalog item + variant…
          { catalogItemId: 'cat-1', variantId: 'v-1', qty: 30 },
          // …a plain line by the warehouse stock item.
          { inventoryItemId: 'inv-2', qty: 4 },
        ],
      });
      expect(dtoA.lines[0]).not.toHaveProperty('inventoryItemId');
      expect(dtoA.lines[1]).not.toHaveProperty('catalogItemId');
      expect(dtoA.idempotencyKey).toMatch(/^rx51:po-1:A:[0-9a-f]{16}$/);
      expect(actorA).toBe(actor);
      expect(typeof optsA.inTx).toBe('function');

      // The link row: written only through the transfer's tx, lineNo → PO line.
      expect(env.transferTx.purchaseOrderTransfer.create).toHaveBeenCalledTimes(
        3,
      );
      const linkA =
        env.transferTx.purchaseOrderTransfer.create.mock.calls[0][0];
      expect(linkA.data).toMatchObject({
        businessId: 'wh',
        purchaseOrderId: 'po-1',
        toBusinessId: 'A',
        transferId: results[0].transferId,
        runKey: 'run-1',
        createdBy: 'u-mgr',
        lines: [
          { lineNo: 1, purchaseOrderItemId: 'L1' },
          { lineNo: 2, purchaseOrderItemId: 'L2' },
        ],
      });
      expect(env.po.allocationLeaseKey).toBeNull();
    });

    it('the transfer key is stable per run + branch, and differs for another run', async () => {
      const keys = async (key: string) => {
        const env = setup({ allocs: ABC_L1() });
        await run(env, key);
        return env.transferService.create.mock.calls.map(
          (c: any[]) => c[1].idempotencyKey,
        );
      };
      const a = await keys('run-1');
      const b = await keys('run-1');
      const c = await keys('run-2');
      expect(a).toEqual(b);
      expect(new Set(a).size).toBe(3);
      for (let i = 0; i < 3; i++) expect(c[i]).not.toBe(a[i]);
      // The raw run key is never in it (hashed).
      for (const k of a) expect(k).not.toContain('run-1');
    });

    it('a short receipt is split pro rata (50 vs 30/20/50 → 15/10/25), never what was allocated', async () => {
      const env = setup({ allocs: ABC_L1(), items: [short50()] });
      await run(env);
      expect(createdQty(env)).toEqual([
        ['A', 15],
        ['B', 10],
        ['C', 25],
      ]);
      // The line is still open: nothing settled short.
      expect(env.allocs().map((a) => a.shortBase.toString())).toEqual([
        '0',
        '0',
        '0',
      ]);
    });

    it('a closed-short line: after sending what came, the unmet want is settled as short (inside $transaction)', async () => {
      const env = setup({ allocs: ABC_L1(), items: [closedShort50()] });
      await run(env);
      expect(allocTriples(env)).toEqual([
        ['A', '15', '15'],
        ['B', '10', '10'],
        ['C', '25', '25'],
      ]);
      // Settled through the transaction client, under the PO row lock.
      expect(env.tx.purchaseOrderAllocation.updateMany).toHaveBeenCalledTimes(
        3,
      );
      expect(env.tx.$queryRaw).toHaveBeenCalled();
    });

    it('the lease is released even when the run throws (only this attempt’s token)', async () => {
      const env = setup({
        allocs: ABC_L1(),
        refuse: { A: new Error('db down') },
      });
      await expect(run(env)).rejects.toThrow('db down');
      expect(env.po.allocationLeaseKey).toBeNull();
      expect(env.po.allocationLeaseUntil).toBeNull();
      expect(env.tokens).toHaveLength(1);
      // A per-attempt token: the key's hash + a random part, never the raw key.
      expect(env.tokens[0]).toMatch(/^[0-9a-f]{16}:[0-9a-f-]{12}$/);
      expect(env.tokens[0]).not.toContain('run-1');
      const release = env.prisma.purchaseOrder.updateMany.mock.calls.at(-1)[0];
      expect(release.where).toEqual({
        id: 'po-1',
        businessId: 'wh',
        allocationLeaseKey: env.tokens[0],
      });
    });
  });
});
