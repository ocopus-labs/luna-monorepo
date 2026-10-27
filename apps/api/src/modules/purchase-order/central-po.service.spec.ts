/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CentralPoService } from './central-po.service';

/**
 * RX-51 central buying at the warehouse, the service half. What these tests
 * hold the service to:
 *
 * - **Tenant**: every row it reads or writes is the warehouse's own
 *   (`businessId` = the acting business); the branch is only ever the
 *   `toBusinessId` of a transfer the warehouse creates as its source.
 * - **Money/stock path**: the quantities handed to `TransferService.create`
 *   come from the server's plan (short receipt split pro rata), never from
 *   the request; the PO↔transfer link row is written through the `tx` the
 *   transfer service passes to `inTx` (same transaction as the transfer).
 * - **Idempotency**: a retried run replays the branches it already made and
 *   creates only the rest, with the same per-branch transfer key.
 * - **Leases**: one run at a time, always released.
 */

const D = (v: number | string) => new Prisma.Decimal(v);

type Item = {
  id: string;
  qtyBase: number;
  receivedBase: number;
  closedAt?: Date | null;
  closedShort?: boolean;
  sortOrder: number;
  catalogItemId?: string | null;
  variantId?: string | null;
  inventoryItemId: string;
  description: string;
};

type Alloc = {
  purchaseOrderItemId: string;
  toBusinessId: string;
  qtyBase: number;
  shortBase?: number;
  sortOrder: number;
};

type SeedTransfer = {
  id: string;
  toBusinessId: string;
  status: string;
  runKey?: string;
  lines: Array<{
    itemId: string;
    requested: number;
    sent?: number | null;
    received?: number;
  }>;
};

/** What a race hook can touch: the fake's state and the service. */
interface Hooks {
  po: Record<string, any>;
  addTransfer: (t: SeedTransfer) => void;
  transfers: Array<Record<string, any>>;
  links: Array<Record<string, any>>;
  service: CentralPoService | null;
}

const PARTNERS = [
  { id: 'A', name: 'Branch A', kind: 'store', document: 'challan' },
  { id: 'B', name: 'Branch B', kind: 'store', document: 'invoice' },
  { id: 'C', name: 'Branch C', kind: 'store', document: 'challan' },
];

const actor = { userId: 'u-mgr', name: 'Asha', role: 'manager' };

function setup(
  opts: {
    kind?: string;
    status?: string;
    items?: Item[];
    allocs?: Alloc[];
    transfers?: SeedTransfer[];
    lease?: { key: string; until: Date } | null;
    partners?: typeof PARTNERS;
    /** Catalog item → the warehouse stock item the transfer resolves it to. */
    stockLink?: Record<string, string>;
    /** Branches the transfer service refuses. */
    refuse?: Record<string, Error>;
    /** Runs when a lease is asked for (before it is checked): a race. */
    onAcquire?: (h: Hooks) => void;
    /** Runs inside transfers.create just before `inTx`: a race. */
    beforeInTx?: (dto: any, h: Hooks) => unknown;
  } = {},
) {
  const items: Item[] = opts.items ?? [
    {
      id: 'L1',
      qtyBase: 100,
      receivedBase: 100,
      sortOrder: 0,
      catalogItemId: 'cat-1',
      variantId: 'v-1',
      inventoryItemId: 'inv-1',
      description: 'Kurta M',
    },
    {
      id: 'L2',
      qtyBase: 10,
      receivedBase: 10,
      sortOrder: 1,
      catalogItemId: null,
      variantId: null,
      inventoryItemId: 'inv-2',
      description: 'Hangers',
    },
  ];
  const po: Record<string, any> = {
    id: 'po-1',
    businessId: 'wh',
    orderNumber: 'PO-0001',
    status: opts.status ?? 'sent',
    allocationLeaseKey: opts.lease?.key ?? null,
    allocationLeaseUntil: opts.lease?.until ?? null,
  };
  let allocs: Array<Record<string, any>> = (opts.allocs ?? []).map((a) => ({
    businessId: 'wh',
    purchaseOrderId: 'po-1',
    ...a,
    qtyBase: D(a.qtyBase),
    shortBase: D(a.shortBase ?? 0),
  }));
  const links: Array<Record<string, any>> = [];
  const transfers: Array<Record<string, any>> = [];
  const addTransfer = (t: SeedTransfer) => {
    transfers.push({
      id: t.id,
      businessId: 'wh',
      toBusinessId: t.toBusinessId,
      status: t.status,
      documentKind: 'challan',
      challanNumber: null,
      invoiceNumber: null,
      createdAt: new Date('2026-10-20T10:00:00Z'),
      lines: t.lines.map((l, i) => ({
        lineNo: i + 1,
        qtyRequestedBase: D(l.requested),
        qtySentBase: l.sent == null ? null : D(l.sent),
        qtyReceivedBase: D(l.received ?? 0),
      })),
    });
    links.push({
      businessId: 'wh',
      purchaseOrderId: 'po-1',
      toBusinessId: t.toBusinessId,
      transferId: t.id,
      runKey: t.runKey ?? 'run-0',
      lines: t.lines.map((l, i) => ({
        lineNo: i + 1,
        purchaseOrderItemId: l.itemId,
      })),
    });
  };
  for (const t of opts.transfers ?? []) addTransfer(t);

  /** Every Prisma call: model, op, args (for the tenant assertions). */
  const calls: Array<{ model: string; op: string; args: any }> = [];
  const rec = <T extends (...a: any[]) => any>(
    model: string,
    op: string,
    fn: T,
  ) =>
    jest.fn(async (args: any) => {
      calls.push({ model, op, args });
      return fn(args);
    });
  const rawValues: unknown[][] = [];

  const poRow = () => ({
    ...po,
    items: [...items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((i) => ({
        ...i,
        businessId: 'wh',
        purchaseOrderId: 'po-1',
        qtyBase: D(i.qtyBase),
        receivedBase: D(i.receivedBase),
        closedAt: i.closedAt ?? null,
        closedShort: i.closedShort ?? false,
        unit: 'pc',
        inventoryItem: { baseUnit: 'pc' },
      })),
    allocations: allocs.map((a) => ({ ...a })),
    allocationTransfers: links.map((l) => ({ ...l })),
  });

  const tokens: string[] = [];
  const hooks: Hooks = { po, addTransfer, transfers, links, service: null };
  const models = {
    business: {
      findUnique: rec('business', 'findUnique', async ({ where }: any) =>
        where.id === 'wh' ? { businessKind: opts.kind ?? 'warehouse' } : null,
      ),
    },
    purchaseOrder: {
      findFirst: rec('purchaseOrder', 'findFirst', async ({ where }: any) =>
        where.id === po.id && where.businessId === po.businessId
          ? poRow()
          : null,
      ),
      updateMany: rec(
        'purchaseOrder',
        'updateMany',
        async ({ where, data }: any) => {
          if (where.id !== po.id || where.businessId !== po.businessId) {
            return { count: 0 };
          }
          if (where.OR) {
            opts.onAcquire?.(hooks);
            const free = where.OR.some(
              (c: any) =>
                (c.allocationLeaseUntil === null &&
                  po.allocationLeaseUntil === null) ||
                (c.allocationLeaseUntil?.lt &&
                  po.allocationLeaseUntil &&
                  po.allocationLeaseUntil < c.allocationLeaseUntil.lt) ||
                (c.allocationLeaseKey !== undefined &&
                  c.allocationLeaseKey === po.allocationLeaseKey),
            );
            if (!free) return { count: 0 };
          }
          if (
            where.allocationLeaseKey !== undefined &&
            where.allocationLeaseKey !== po.allocationLeaseKey
          ) {
            return { count: 0 };
          }
          Object.assign(po, data);
          if (where.OR) tokens.push(data.allocationLeaseKey);
          return { count: 1 };
        },
      ),
    },
    stockTransfer: {
      findMany: rec('stockTransfer', 'findMany', async ({ where }: any) =>
        transfers.filter(
          (t) =>
            t.businessId === where.businessId && where.id.in.includes(t.id),
        ),
      ),
    },
    purchaseOrderAllocation: {
      deleteMany: rec(
        'purchaseOrderAllocation',
        'deleteMany',
        async ({ where }: any) => {
          const before = allocs.length;
          allocs = allocs.filter(
            (a) =>
              !(
                a.businessId === where.businessId &&
                a.purchaseOrderId === where.purchaseOrderId
              ),
          );
          return { count: before - allocs.length };
        },
      ),
      createMany: rec(
        'purchaseOrderAllocation',
        'createMany',
        async ({ data }: any) => {
          for (const r of data) {
            allocs.push({
              ...r,
              qtyBase: D(r.qtyBase),
              shortBase: D(r.shortBase),
            });
          }
          return { count: data.length };
        },
      ),
      updateMany: rec(
        'purchaseOrderAllocation',
        'updateMany',
        async ({ where, data }: any) => {
          const hit = allocs.filter(
            (a) =>
              a.businessId === where.businessId &&
              a.purchaseOrderId === where.purchaseOrderId &&
              a.purchaseOrderItemId === where.purchaseOrderItemId &&
              a.toBusinessId === where.toBusinessId,
          );
          for (const a of hit) {
            a.qtyBase = D(data.qtyBase);
            a.shortBase = a.shortBase.plus(D(data.shortBase.increment));
          }
          return { count: hit.length };
        },
      ),
    },
    auditLog: {
      create: rec('auditLog', 'create', async ({ data }: any) => data),
    },
  };
  const $queryRaw = jest.fn(
    async (_s: TemplateStringsArray, ...v: unknown[]) => {
      rawValues.push(v);
      return [];
    },
  );
  const tx = { ...models, $queryRaw };
  const prisma = {
    ...models,
    $queryRaw,
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };

  // The transaction the transfer service opens: the order's reads and row
  // lock go through it too, but the link row exists only here, so a link
  // row can only land through `inTx`'s tx.
  const transferTx = {
    ...models,
    $queryRaw,
    purchaseOrderTransfer: {
      create: jest.fn(async ({ data }: any) => {
        calls.push({
          model: 'purchaseOrderTransfer',
          op: 'create',
          args: { data },
        });
        links.push({ ...data });
        return data;
      }),
    },
  };
  let seq = 0;
  const transferService = {
    partnersOf: jest.fn<Promise<typeof PARTNERS>, [string]>(
      async () => opts.partners ?? PARTNERS,
    ),
    cancel: jest.fn(async (_b: string, id: string) => {
      const t = transfers.find((x) => x.id === id);
      t.status = 'cancelled';
      return { transfer: { id } };
    }),
    create: jest.fn(
      async (
        _b: string,
        dto: any,
        _a: unknown,
        o: { inTx?: (...a: any[]) => Promise<void> } = {},
      ) => {
        const refusal = opts.refuse?.[dto.toBusinessId];
        if (refusal) throw refusal;
        const id = `t-new-${++seq}`;
        const made = dto.lines.map((l: any, i: number) => ({
          lineNo: i + 1,
          fromItemId: l.catalogItemId
            ? (opts.stockLink?.[l.catalogItemId] ?? 'inv-1')
            : l.inventoryItemId,
        }));
        const row = {
          id,
          businessId: dto.fromBusinessId,
          toBusinessId: dto.toBusinessId,
          status: 'approved',
          documentKind: 'challan',
          challanNumber: null,
          invoiceNumber: null,
          createdAt: new Date(),
          lines: dto.lines.map((l: any, i: number) => ({
            lineNo: i + 1,
            qtyRequestedBase: D(l.qty),
            qtySentBase: null,
            qtyReceivedBase: D(0),
          })),
        };
        transfers.push(row);
        try {
          await opts.beforeInTx?.(dto, hooks);
          await o.inTx?.(transferTx, id, made);
        } catch (e) {
          transfers.splice(transfers.indexOf(row), 1); // rolled back
          throw e;
        }
        return { transfer: { id } };
      },
    ),
  };
  const service = new CentralPoService(prisma as any, transferService as any);
  hooks.service = service;
  return {
    tokens,
    service,
    prisma,
    tx,
    transferTx,
    transferService,
    po,
    allocs: () => allocs,
    links,
    transfers,
    calls,
    rawValues,
  };
}

const ABC_L1 = (): Alloc[] => [
  { purchaseOrderItemId: 'L1', toBusinessId: 'A', qtyBase: 30, sortOrder: 0 },
  { purchaseOrderItemId: 'L1', toBusinessId: 'B', qtyBase: 20, sortOrder: 1 },
  { purchaseOrderItemId: 'L1', toBusinessId: 'C', qtyBase: 50, sortOrder: 2 },
];

const entries = (rows: Array<[string, string, number]>) =>
  rows.map(([purchaseOrderItemId, businessId, qty]) => ({
    purchaseOrderItemId,
    businessId,
    qty,
  }));

const allocOf = (env: ReturnType<typeof setup>, item: string, b: string) =>
  env
    .allocs()
    .find((a) => a.purchaseOrderItemId === item && a.toBusinessId === b);

/** L1 with 50 of 100 received (a short receipt). */
const short50 = (): Item => ({
  id: 'L1',
  qtyBase: 100,
  receivedBase: 50,
  sortOrder: 0,
  inventoryItemId: 'inv-1',
  description: 'Kurta M',
});

/** Every live (not cancelled) transfer's requested quantity, summed. */
const requestedTotal = (env: ReturnType<typeof setup>) =>
  env.transfers
    .filter((t) => t.status !== 'cancelled')
    .reduce(
      (sum, t) =>
        sum +
        t.lines.reduce(
          (s2: number, l: any) => s2 + Number(l.qtyRequestedBase),
          0,
        ),
      0,
    );

describe('CentralPoService (RX-51)', () => {
  describe('tenant isolation', () => {
    it('every where/data it writes is the warehouse’s; transfers are created as the warehouse', async () => {
      const env = setup();
      await env.service.setAllocations(
        'wh',
        'po-1',
        {
          entries: entries([
            ['L1', 'A', 30],
            ['L1', 'B', 20],
            ['L2', 'C', 10],
          ]),
          idempotencyKey: 'edit-1',
        },
        actor,
      );
      await env.service.createTransfers('wh', 'po-1', 'run-1', actor);

      expect(env.calls.length).toBeGreaterThan(0);
      for (const c of env.calls) {
        if (c.model === 'business') {
          // The acting business's own kind, by its id.
          expect(c.args.where.id).toBe('wh');
          continue;
        }
        if (c.args.where) expect(c.args.where.businessId).toBe('wh');
        const data = c.args.data;
        if (Array.isArray(data)) {
          for (const r of data) expect(r.businessId).toBe('wh');
        } else if (data && 'businessId' in data) {
          expect(data.businessId).toBe('wh');
        }
      }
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
      await expect(
        env.service.setAllocations(
          'wh',
          'po-1',
          { entries: entries([['L1', 'A', 1]]), idempotencyKey: 'k' },
          actor,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_NOT_WAREHOUSE' },
      });
      await expect(
        env.service.createTransfers('wh', 'po-1', 'run-1', actor),
      ).rejects.toMatchObject({
        response: { code: 'PO_ALLOCATION_NOT_WAREHOUSE' },
      });
      expect(env.transferService.create).not.toHaveBeenCalled();
      const v = await env.service.view('wh', 'po-1');
      expect(v).toMatchObject({ warehouse: false, editable: false, lines: [] });
    });

    it('a cancelled order: 409 PO_ALLOCATION_CLOSED for edits and runs', async () => {
      const env = setup({ status: 'cancelled', allocs: ABC_L1() });
      await expect(
        env.service.setAllocations(
          'wh',
          'po-1',
          { entries: entries([['L1', 'A', 1]]), idempotencyKey: 'k' },
          actor,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'PO_ALLOCATION_CLOSED' },
      });
      await expect(
        env.service.createTransfers('wh', 'po-1', 'run-1', actor),
      ).rejects.toMatchObject({ response: { code: 'PO_ALLOCATION_CLOSED' } });
      expect(
        env.prisma.purchaseOrderAllocation.createMany,
      ).not.toHaveBeenCalled();
      expect(env.transferService.create).not.toHaveBeenCalled();
    });
  });

  describe('setAllocations', () => {
    it('more than the line ordered: 422 PO_ALLOCATION_INVALID (over_ordered), nothing written', async () => {
      const env = setup();
      await expect(
        env.service.setAllocations(
          'wh',
          'po-1',
          {
            entries: entries([
              ['L2', 'A', 6],
              ['L2', 'B', 5],
            ]),
            idempotencyKey: 'k',
          },
          actor,
        ),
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
        await expect(
          env.service.setAllocations(
            'wh',
            'po-1',
            { entries: entries([['L1', b, 5]]), idempotencyKey: 'k' },
            actor,
          ),
        ).rejects.toMatchObject({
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
      await env.service.setAllocations(
        'wh',
        'po-1',
        {
          entries: entries([
            ['L1', 'C', 40],
            ['L1', 'A', 30],
          ]),
          idempotencyKey: 'k',
        },
        actor,
      );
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
        env.service.setAllocations(
          'wh',
          'po-1',
          {
            entries: entries([
              ['L1', 'A', 10],
              ['L1', 'B', 20],
              ['L1', 'C', 50],
            ]),
            idempotencyKey: 'k',
          },
          actor,
        ),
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
      await env.service.setAllocations(
        'wh',
        'po-1',
        { entries: entries([['L1', 'A', 20]]), idempotencyKey: 'k2' },
        actor,
      );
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
      await env.service.setAllocations(
        'wh',
        'po-1',
        {
          entries: entries([
            ['L1', 'A', 30],
            ['L1', 'B', 5],
            ['L1', 'C', 50],
          ]),
          idempotencyKey: 'edit-9',
        },
        actor,
      );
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

  describe('createTransfers', () => {
    it('a run in progress (lease held by another key): 409 PO_ALLOCATION_BUSY', async () => {
      const until = new Date(Date.now() + 60_000);
      const env = setup({
        allocs: ABC_L1(),
        lease: { key: 'other-run', until },
      });
      await expect(
        env.service.createTransfers('wh', 'po-1', 'run-1', actor),
      ).rejects.toMatchObject({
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
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
      expect(results.every((r) => r.status === 'created')).toBe(true);
      expect(env.po.allocationLeaseKey).toBeNull();
    });

    it('nothing received for the branches: 409 PO_ALLOCATION_NOTHING_TO_SEND; lease released', async () => {
      const env = setup({
        allocs: ABC_L1(),
        items: [
          {
            id: 'L1',
            qtyBase: 100,
            receivedBase: 0,
            sortOrder: 0,
            inventoryItemId: 'inv-1',
            description: 'Kurta M',
          },
        ],
      });
      await expect(
        env.service.createTransfers('wh', 'po-1', 'run-1', actor),
      ).rejects.toMatchObject({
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
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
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
      const keys = async (run: string) => {
        const env = setup({ allocs: ABC_L1() });
        await env.service.createTransfers('wh', 'po-1', run, actor);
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
      const env = setup({
        allocs: ABC_L1(),
        items: [
          {
            id: 'L1',
            qtyBase: 100,
            receivedBase: 50,
            sortOrder: 0,
            inventoryItemId: 'inv-1',
            description: 'Kurta M',
          },
        ],
      });
      await env.service.createTransfers('wh', 'po-1', 'run-1', actor);
      const qty = env.transferService.create.mock.calls.map((c: any[]) => [
        c[1].toBusinessId,
        c[1].lines[0].qty,
      ]);
      expect(qty).toEqual([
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
      const env = setup({
        allocs: ABC_L1(),
        items: [
          {
            id: 'L1',
            qtyBase: 100,
            receivedBase: 50,
            closedAt: new Date('2026-10-21T00:00:00Z'),
            closedShort: true,
            sortOrder: 0,
            inventoryItemId: 'inv-1',
            description: 'Kurta M',
          },
        ],
      });
      await env.service.createTransfers('wh', 'po-1', 'run-1', actor);
      expect(
        env
          .allocs()
          .map((a) => [
            a.toBusinessId,
            a.qtyBase.toString(),
            a.shortBase.toString(),
          ]),
      ).toEqual([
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
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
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
        refuse: {
          B: new ConflictException({
            code: 'TRANSFER_NEEDS_GSTIN',
            message: 'Branch B has no GSTIN.',
          }),
        },
      });
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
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
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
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
      const refuse: Record<string, Error> = {
        B: new ConflictException({
          code: 'TRANSFER_NEEDS_GSTIN',
          message: 'x',
        }),
      };
      const env = setup({ allocs: ABC_L1(), refuse });
      const first = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
      const keyB = (env.transferService.create.mock.calls as any[]).find(
        (c) => c[1].toBusinessId === 'B',
      )[1].idempotencyKey;
      delete refuse.B; // the GSTIN was fixed
      env.transferService.create.mockClear();

      const second = await env.service.createTransfers(
        'wh',
        'po-1',
        'run-1',
        actor,
      );
      expect(second.results.map((r) => [r.businessId, r.status])).toEqual([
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
      const refuse: Record<string, Error> = {
        B: new ConflictException({
          code: 'TRANSFER_NEEDS_GSTIN',
          message: 'x',
        }),
      };
      const env = setup({ allocs: ABC_L1(), refuse, items: [short50()] });
      await env.service.createTransfers('wh', 'po-1', 'run-1', actor);
      // A 15 and C 25 went; 10 of the 50 received are left.
      delete refuse.B;
      env.transferService.create.mockClear();
      await env.service.createTransfers('wh', 'po-1', 'run-1', actor);
      expect(env.transferService.create).toHaveBeenCalledTimes(1);
      const [, dto] = env.transferService.create.mock.calls[0] as any[];
      expect(dto.toBusinessId).toBe('B');
      // 10 over wants 15/20/25 → 3/3/4 (A's 3 and C's 4 wait: replayed).
      expect(dto.lines[0].qty).toBe(3);
      expect(requestedTotal(env)).toBeLessThanOrEqual(50);
    });

    it('the lease is released even when the run throws (only this attempt’s token)', async () => {
      const env = setup({
        allocs: ABC_L1(),
        refuse: { A: new Error('db down') },
      });
      await expect(
        env.service.createTransfers('wh', 'po-1', 'run-1', actor),
      ).rejects.toThrow('db down');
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

  describe('money-path review regressions', () => {
    it('retrying key K after an interleaved K2 run (short receipt) never requests more than was received', async () => {
      const refuse: Record<string, Error> = {
        B: new ConflictException({
          code: 'TRANSFER_NEEDS_GSTIN',
          message: 'x',
        }),
      };
      const env = setup({ allocs: ABC_L1(), refuse, items: [short50()] });
      // K: A 15, C 25 created, B refused.
      await env.service.createTransfers('wh', 'po-1', 'K', actor);
      delete refuse.B;
      // K2: the 10 left split over wants 15/20/25 → 3/3/4.
      const k2 = await env.service.createTransfers('wh', 'po-1', 'K2', actor);
      expect(k2.results.map((r) => [r.businessId, r.status])).toEqual([
        ['A', 'created'],
        ['B', 'created'],
        ['C', 'created'],
      ]);
      expect(requestedTotal(env)).toBe(50);
      env.transferService.create.mockClear();
      // Retrying K now: nothing left; A and C replay, B gets nothing.
      const retry = await env.service.createTransfers('wh', 'po-1', 'K', actor);
      expect(retry.results.map((r) => [r.businessId, r.status])).toEqual([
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
      const first = await env.service.createTransfers('wh', 'po-1', 'K', actor);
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
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'K',
        actor,
      );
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
          if (
            dto.toBusinessId !== 'A' ||
            h.links.some((l) => l.runKey === 'K2')
          ) {
            return;
          }
          h.addTransfer({
            id: 't-k2',
            toBusinessId: 'C',
            status: 'approved',
            runKey: 'K2',
            lines: [{ itemId: 'L1', requested: 45 }],
          });
        },
      });
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'K',
        actor,
      );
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
      await env.service.setAllocations(
        'wh',
        'po-1',
        {
          entries: entries([
            ['L1', 'A', 30],
            ['L1', 'B', 5],
            ['L1', 'C', 50],
          ]),
          idempotencyKey: 'edit-1',
        },
        actor,
      );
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
      await expect(
        env.service.setAllocations(
          'wh',
          'po-1',
          { entries: entries([['L1', 'A', 1]]), idempotencyKey: 'e' },
          actor,
        ),
      ).rejects.toMatchObject({ response: { code: 'PO_ALLOCATION_BUSY' } });
      expect(
        env.prisma.purchaseOrderAllocation.deleteMany,
      ).not.toHaveBeenCalled();
    });

    it('a closed line whose last goods were already sent: createTransfers settles the short, returns [] (no 409), state sent', async () => {
      const env = setup({
        allocs: ABC_L1(),
        items: [
          {
            ...short50(),
            closedAt: new Date('2026-10-21T00:00:00Z'),
            closedShort: true,
          },
        ],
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

      const { results, allocation } = await env.service.createTransfers(
        'wh',
        'po-1',
        'K',
        actor,
      );
      expect(results).toEqual([]);
      expect(env.transferService.create).not.toHaveBeenCalled();
      expect(allocation.state).toBe('sent');
      expect(allocation.canCreateTransfers).toBe(false);
      expect(
        env
          .allocs()
          .map((a) => [
            a.toBusinessId,
            a.qtyBase.toString(),
            a.shortBase.toString(),
          ]),
      ).toEqual([
        ['A', '15', '15'],
        ['B', '10', '10'],
        ['C', '25', '25'],
      ]);
      // Settled once: a second press has nothing to do.
      await expect(
        env.service.createTransfers('wh', 'po-1', 'K2', actor),
      ).rejects.toMatchObject({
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
      const { results } = await env.service.createTransfers(
        'wh',
        'po-1',
        'K',
        actor,
      );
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
