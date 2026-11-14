/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma fake */
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CentralPoService } from 'src/modules/purchase-order/central-po.service';

/**
 * RX-51 central buying at the warehouse: the hand-built Prisma and
 * TransferService fakes the `central-po-*.spec.ts` files share. Specs must
 * `jest.mock('src/modules/prisma/prisma.service', …)` themselves (hoisted).
 *
 * What the fake models:
 * - the PO row with its lines, allocation rows and PO↔transfer link rows;
 * - the allocation lease (`updateMany` with `OR` takes it when free or
 *   expired; with `allocationLeaseKey` releases only that token);
 * - the transfer service's own transaction: the link row exists only on
 *   `transferTx`, so a link row can only land through `inTx`'s tx, and a
 *   throw inside `inTx` rolls the new transfer back.
 */

export const D = (v: number | string) => new Prisma.Decimal(v);

export type Item = {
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

export type Alloc = {
  purchaseOrderItemId: string;
  toBusinessId: string;
  qtyBase: number;
  shortBase?: number;
  sortOrder: number;
};

export type SeedTransfer = {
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
export interface Hooks {
  po: Record<string, any>;
  addTransfer: (t: SeedTransfer) => void;
  transfers: Array<Record<string, any>>;
  links: Array<Record<string, any>>;
  service: CentralPoService | null;
}

export const PARTNERS = [
  { id: 'A', name: 'Branch A', kind: 'store', document: 'challan' },
  { id: 'B', name: 'Branch B', kind: 'store', document: 'invoice' },
  { id: 'C', name: 'Branch C', kind: 'store', document: 'challan' },
];

export const actor = { userId: 'u-mgr', name: 'Asha', role: 'manager' };

export interface SetupOpts {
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
}

type Row = Record<string, any>;

/** The fake's mutable tables. */
interface State {
  items: Item[];
  po: Row;
  allocs: Row[];
  links: Row[];
  transfers: Row[];
  tokens: string[];
}

type Call = { model: string; op: string; args: any };
type Rec = <T extends (...a: any[]) => any>(
  model: string,
  op: string,
  fn: T,
) => jest.Mock;

const defaultItems = (): Item[] => [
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

function initialState(opts: SetupOpts): State {
  return {
    items: opts.items ?? defaultItems(),
    po: {
      id: 'po-1',
      businessId: 'wh',
      orderNumber: 'PO-0001',
      status: opts.status ?? 'sent',
      allocationLeaseKey: opts.lease?.key ?? null,
      allocationLeaseUntil: opts.lease?.until ?? null,
    },
    allocs: (opts.allocs ?? []).map((a) => ({
      businessId: 'wh',
      purchaseOrderId: 'po-1',
      ...a,
      qtyBase: D(a.qtyBase),
      shortBase: D(a.shortBase ?? 0),
    })),
    links: [],
    transfers: [],
    tokens: [],
  };
}

const seedTransferLines = (t: SeedTransfer) =>
  t.lines.map((l, i) => ({
    lineNo: i + 1,
    qtyRequestedBase: D(l.requested),
    qtySentBase: l.sent == null ? null : D(l.sent),
    qtyReceivedBase: D(l.received ?? 0),
  }));

/** Seeds a transfer the warehouse already made, with its link row. */
function transferAdder(state: State) {
  return (t: SeedTransfer) => {
    state.transfers.push({
      id: t.id,
      businessId: 'wh',
      toBusinessId: t.toBusinessId,
      status: t.status,
      documentKind: 'challan',
      challanNumber: null,
      invoiceNumber: null,
      createdAt: new Date('2026-10-20T10:00:00Z'),
      lines: seedTransferLines(t),
    });
    state.links.push({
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
}

const itemRow = (i: Item) => ({
  ...i,
  businessId: 'wh',
  purchaseOrderId: 'po-1',
  qtyBase: D(i.qtyBase),
  receivedBase: D(i.receivedBase),
  closedAt: i.closedAt ?? null,
  closedShort: i.closedShort ?? false,
  unit: 'pc',
  inventoryItem: { baseUnit: 'pc' },
});

/** The PO as `findFirst` with `PO_INCLUDE` returns it. */
function poRow(state: State) {
  return {
    ...state.po,
    items: [...state.items]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(itemRow),
    allocations: state.allocs.map((a) => ({ ...a })),
    allocationTransfers: state.links.map((l) => ({ ...l })),
  };
}

const isThisPo = (po: Row, where: any) =>
  where.id === po.id && where.businessId === po.businessId;

const freeWhenNull = (c: any, po: Row) =>
  c.allocationLeaseUntil === null && po.allocationLeaseUntil === null;

const freeWhenExpired = (c: any, po: Row) =>
  !!c.allocationLeaseUntil?.lt &&
  !!po.allocationLeaseUntil &&
  po.allocationLeaseUntil < c.allocationLeaseUntil.lt;

const freeWhenSameKey = (c: any, po: Row) =>
  c.allocationLeaseKey !== undefined &&
  c.allocationLeaseKey === po.allocationLeaseKey;

/** An acquire's `OR`: does any branch match the lease as it stands? */
const leaseFree = (or: any[], po: Row) =>
  or.some(
    (c) =>
      freeWhenNull(c, po) || freeWhenExpired(c, po) || freeWhenSameKey(c, po),
  );

/** A release names a token: only that token's lease is cleared. */
const otherToken = (where: any, po: Row) =>
  where.allocationLeaseKey !== undefined &&
  where.allocationLeaseKey !== po.allocationLeaseKey;

/** `purchaseOrder.updateMany`: the lease acquire (`OR`) and release. */
function leaseUpdate(state: State, opts: SetupOpts, hooks: Hooks) {
  const { po } = state;
  const acquireRefused = (where: any) => {
    if (!where.OR) return false;
    opts.onAcquire?.(hooks);
    return !leaseFree(where.OR, po);
  };
  return async ({ where, data }: any) => {
    if (!isThisPo(po, where)) return { count: 0 };
    if (acquireRefused(where)) return { count: 0 };
    if (otherToken(where, po)) return { count: 0 };
    Object.assign(po, data);
    if (where.OR) state.tokens.push(data.allocationLeaseKey);
    return { count: 1 };
  };
}

const sameAllocation = (a: Row, where: any) =>
  a.businessId === where.businessId &&
  a.purchaseOrderId === where.purchaseOrderId &&
  a.purchaseOrderItemId === where.purchaseOrderItemId &&
  a.toBusinessId === where.toBusinessId;

const onThisOrder = (a: Row, where: any) =>
  a.businessId === where.businessId &&
  a.purchaseOrderId === where.purchaseOrderId;

function allocationModel(state: State, rec: Rec) {
  return {
    deleteMany: rec(
      'purchaseOrderAllocation',
      'deleteMany',
      async ({ where }: any) => {
        const before = state.allocs.length;
        state.allocs = state.allocs.filter((a) => !onThisOrder(a, where));
        return { count: before - state.allocs.length };
      },
    ),
    createMany: rec(
      'purchaseOrderAllocation',
      'createMany',
      async ({ data }: any) => {
        for (const r of data) {
          state.allocs.push({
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
        const hit = state.allocs.filter((a) => sameAllocation(a, where));
        for (const a of hit) {
          a.qtyBase = D(data.qtyBase);
          a.shortBase = a.shortBase.plus(D(data.shortBase.increment));
        }
        return { count: hit.length };
      },
    ),
  };
}

function prismaModels(state: State, opts: SetupOpts, hooks: Hooks, rec: Rec) {
  return {
    business: {
      findUnique: rec('business', 'findUnique', async ({ where }: any) =>
        where.id === 'wh' ? { businessKind: opts.kind ?? 'warehouse' } : null,
      ),
    },
    purchaseOrder: {
      findFirst: rec('purchaseOrder', 'findFirst', async ({ where }: any) =>
        isThisPo(state.po, where) ? poRow(state) : null,
      ),
      updateMany: rec(
        'purchaseOrder',
        'updateMany',
        leaseUpdate(state, opts, hooks),
      ),
    },
    stockTransfer: {
      findMany: rec('stockTransfer', 'findMany', async ({ where }: any) =>
        state.transfers.filter(
          (t) =>
            t.businessId === where.businessId && where.id.in.includes(t.id),
        ),
      ),
    },
    purchaseOrderAllocation: allocationModel(state, rec),
    auditLog: {
      create: rec('auditLog', 'create', async ({ data }: any) => data),
    },
  };
}

/** What each transfer line moves out of at the warehouse. */
const madeLines = (dto: any, opts: SetupOpts) =>
  dto.lines.map((l: any, i: number) => ({
    lineNo: i + 1,
    fromItemId: l.catalogItemId
      ? (opts.stockLink?.[l.catalogItemId] ?? 'inv-1')
      : l.inventoryItemId,
  }));

const newTransferRow = (id: string, dto: any) => ({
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
});

interface TransferFakeDeps {
  state: State;
  opts: SetupOpts;
  hooks: Hooks;
  transferTx: unknown;
}

function transferServiceFake({
  state,
  opts,
  hooks,
  transferTx,
}: TransferFakeDeps) {
  let seq = 0;
  return {
    partnersOf: jest.fn<
      Promise<{ partners: typeof PARTNERS; blocked: unknown[] }>,
      [string]
    >(async () => ({ partners: opts.partners ?? PARTNERS, blocked: [] })),
    cancel: jest.fn(async (_b: string, id: string) => {
      const t = state.transfers.find((x) => x.id === id);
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
        const row = newTransferRow(id, dto);
        state.transfers.push(row);
        try {
          await opts.beforeInTx?.(dto, hooks);
          await o.inTx?.(transferTx, id, madeLines(dto, opts));
        } catch (e) {
          state.transfers.splice(state.transfers.indexOf(row), 1); // rolled back
          throw e;
        }
        return { transfer: { id } };
      },
    ),
  };
}

function recorder() {
  /** Every Prisma call: model, op, args (for the tenant assertions). */
  const calls: Call[] = [];
  const rec: Rec = (model, op, fn) =>
    jest.fn(async (args: any) => {
      calls.push({ model, op, args });
      return fn(args);
    });
  return { calls, rec };
}

function rawLock() {
  const rawValues: unknown[][] = [];
  const $queryRaw = jest.fn(
    async (_s: TemplateStringsArray, ...v: unknown[]) => {
      rawValues.push(v);
      return [];
    },
  );
  return { rawValues, $queryRaw };
}

/**
 * The transaction the transfer service opens: the order's reads and row
 * lock go through it too, but the link row exists only here.
 */
function transferTxFake(
  models: ReturnType<typeof prismaModels>,
  $queryRaw: jest.Mock,
  state: State,
  calls: Call[],
) {
  return {
    ...models,
    $queryRaw,
    purchaseOrderTransfer: {
      create: jest.fn(async ({ data }: any) => {
        calls.push({
          model: 'purchaseOrderTransfer',
          op: 'create',
          args: { data },
        });
        state.links.push({ ...data });
        return data;
      }),
    },
  };
}

export function setup(opts: SetupOpts = {}) {
  const state = initialState(opts);
  const addTransfer = transferAdder(state);
  for (const t of opts.transfers ?? []) addTransfer(t);
  const { calls, rec } = recorder();
  const { rawValues, $queryRaw } = rawLock();
  const hooks: Hooks = {
    po: state.po,
    addTransfer,
    transfers: state.transfers,
    links: state.links,
    service: null,
  };
  const models = prismaModels(state, opts, hooks, rec);
  const tx = { ...models, $queryRaw };
  const prisma = {
    ...models,
    $queryRaw,
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const transferTx = transferTxFake(models, $queryRaw, state, calls);
  const transferService = transferServiceFake({
    state,
    opts,
    hooks,
    transferTx,
  });
  const service = new CentralPoService(prisma as any, transferService as any);
  hooks.service = service;
  return {
    tokens: state.tokens,
    service,
    prisma,
    tx,
    transferTx,
    transferService,
    po: state.po,
    allocs: () => state.allocs,
    links: state.links,
    transfers: state.transfers,
    calls,
    rawValues,
  };
}

export type Env = ReturnType<typeof setup>;

export const ABC_L1 = (): Alloc[] => [
  { purchaseOrderItemId: 'L1', toBusinessId: 'A', qtyBase: 30, sortOrder: 0 },
  { purchaseOrderItemId: 'L1', toBusinessId: 'B', qtyBase: 20, sortOrder: 1 },
  { purchaseOrderItemId: 'L1', toBusinessId: 'C', qtyBase: 50, sortOrder: 2 },
];

export const entries = (rows: Array<[string, string, number]>) =>
  rows.map(([purchaseOrderItemId, businessId, qty]) => ({
    purchaseOrderItemId,
    businessId,
    qty,
  }));

export const allocOf = (env: Env, item: string, b: string) =>
  env
    .allocs()
    .find((a) => a.purchaseOrderItemId === item && a.toBusinessId === b);

/** L1 with 50 of 100 received (a short receipt). */
export const short50 = (): Item => ({
  id: 'L1',
  qtyBase: 100,
  receivedBase: 50,
  sortOrder: 0,
  inventoryItemId: 'inv-1',
  description: 'Kurta M',
});

/** L1 with 50 of 100 received and the line closed short. */
export const closedShort50 = (): Item => ({
  ...short50(),
  closedAt: new Date('2026-10-21T00:00:00Z'),
  closedShort: true,
});

/** Every live (not cancelled) transfer's requested quantity, summed. */
export const requestedTotal = (env: Env) =>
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

/** Branch B refused for a missing GSTIN (delete the key to "fix" it). */
export const refuseB = (message = 'x'): Record<string, Error> => ({
  B: new ConflictException({ code: 'TRANSFER_NEEDS_GSTIN', message }),
});

/** `setAllocations` as the manager, on po-1 of the warehouse. */
export const edit = (
  env: Env,
  rows: Array<[string, string, number]>,
  idempotencyKey = 'k',
) =>
  env.service.setAllocations(
    'wh',
    'po-1',
    { entries: entries(rows), idempotencyKey },
    actor,
  );

/** `createTransfers` as the manager, on po-1 of the warehouse. */
export const run = (env: Env, key = 'run-1') =>
  env.service.createTransfers('wh', 'po-1', key, actor);

/** Each transfer created: [branch, first line's qty]. */
export const createdQty = (env: Env) =>
  env.transferService.create.mock.calls.map((c: any[]) => [
    c[1].toBusinessId,
    c[1].lines[0].qty,
  ]);

/** Each allocation row: [branch, qty, short]. */
export const allocTriples = (env: Env) =>
  env
    .allocs()
    .map((a) => [a.toBusinessId, a.qtyBase.toString(), a.shortBase.toString()]);

/** Each run result: [branch, status]. */
export const statuses = (
  results: Array<{ businessId: string; status: string }>,
) => results.map((r) => [r.businessId, r.status]);

const expectRowsScoped = (data: any) => {
  if (Array.isArray(data)) {
    for (const r of data) expect(r.businessId).toBe('wh');
    return;
  }
  if (data && 'businessId' in data) expect(data.businessId).toBe('wh');
};

/** One recorded Prisma call names only the warehouse as its tenant. */
export function expectCallScoped(c: Call): void {
  if (c.model === 'business') {
    // The acting business's own kind, by its id.
    expect(c.args.where.id).toBe('wh');
    return;
  }
  if (c.args.where) expect(c.args.where.businessId).toBe('wh');
  expectRowsScoped(c.args.data);
}
