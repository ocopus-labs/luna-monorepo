/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma fake */
/**
 * The hand-built transfer fake shared by the TransferService specs. The
 * specs mock `src/modules/catalog`, `src/modules/tax` and `src/lib/billing`
 * (jest.mock is per test file); the requires below read those mocks.
 */
import { Prisma } from '@prisma/client';
import {
  createFakeStockDb,
  matches,
  type FakeRecipe,
} from '../../../../test/helpers/fake-stock-db';
import { TransferService } from './transfer.service';

// eslint-disable-next-line @typescript-eslint/no-require-imports
export const tax = require('src/modules/tax');
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const billing = require('src/lib/billing');
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const catalog = require('src/modules/catalog');

export const D = (v: unknown) => new Prisma.Decimal(v as string);
export const G = '27AAACR5055K1Z7';
// A valid Gujarat GSTIN of the same PAN (another registration: RX-11).
export const G2 = '24AAACR5055K1ZD';
// A second Maharashtra registration of the same PAN (s.25(2)).
export const G3 = '27AAACR5055K2Z6';
export const settings = (gstin: string | null) => ({
  tax: gstin ? { regime: 'gst_india', registrationNumber: gstin } : {},
});

export const OUTLETS = [
  // The brand's warehouse and a store: company outlets, one GSTIN.
  {
    id: 'wh',
    ownerId: 'o1',
    franchiseId: 'f1',
    franchiseRelation: 'company',
    gstin: G,
    businessKind: 'warehouse',
  },
  {
    id: 'st',
    ownerId: 'o1',
    franchiseId: 'f1',
    franchiseRelation: 'company',
    gstin: G,
  },
  // A franchisee in the same brand: another legal entity.
  {
    id: 'fz',
    ownerId: 'o3',
    franchiseId: 'f1',
    franchiseRelation: 'franchisee',
    gstin: G,
  },
  // A company outlet in another state (another GSTIN).
  {
    id: 'gj',
    ownerId: 'o1',
    franchiseId: 'f1',
    franchiseRelation: 'company',
    gstin: G2,
  },
  // A second registration in Maharashtra (RX-11 intra-state invoice).
  {
    id: 'mh',
    ownerId: 'o1',
    franchiseId: 'f1',
    franchiseRelation: 'company',
    gstin: G3,
  },
  // Another owner's brand.
  {
    id: 'xx',
    ownerId: 'o9',
    franchiseId: 'f9',
    franchiseRelation: 'company',
    gstin: G,
  },
].map((o) => ({
  name: o.id.toUpperCase(),
  status: 'active',
  closingRequestedAt: null,
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  address: { street: '1 Link Rd', city: 'Mumbai', postalCode: '400053' },
  enabledFeatures: ['inventory', 'stock-transfers'],
  businessKind: 'store',
  ...o,
  settings: settings(o.gstin),
}));

const DEC_LINE = [
  'gstRate',
  'taxableValue',
  'cgstAmount',
  'sgstAmount',
  'igstAmount',
  'cnTaxable',
  'cnCgst',
  'cnSgst',
  'cnIgst',
  'qtyRequestedBase',
  'qtySentBase',
  'unitCostBase',
  'valueSent',
  'qtyReceivedBase',
  'qtyDamagedBase',
  'qtyShortBase',
  'qtyExcessBase',
  'valueReceived',
  'valueShort',
  'valueExcess',
  'valueDamaged',
  'valueRounding',
];
const DEC_HEAD = [
  'taxableValue',
  'cgstAmount',
  'sgstAmount',
  'igstAmount',
  'invoiceTotal',
  'itcCgst',
  'itcSgst',
  'itcIgst',
  'creditNoteTaxable',
  'creditNoteCgst',
  'creditNoteSgst',
  'creditNoteIgst',
  'creditNoteTotal',
  'valueSent',
  'valueReceived',
  'valueShort',
  'valueExcess',
  'valueDamaged',
  'valueRounding',
];

export function decs(row: Record<string, any>, keys: string[]) {
  const out = { ...row };
  for (const k of keys) out[k] = row[k] == null ? null : D(row[k]);
  return out;
}

export function uniqueViolation() {
  return Object.assign(new Error('unique'), { code: 'P2002' });
}

/** The outlets' stock items (the warehouse's at `srcStock`, the store's in `destUnit`). */
function seedItems(seed: { srcStock?: string; destUnit?: string }) {
  return [
    {
      id: 'w-kurta-m',
      businessId: 'wh',
      baseUnit: 'pc',
      displayUnit: 'piece',
      stockBase: seed.srcStock ?? '10',
      avgCostBase: '400',
    },
    {
      // RX-11: never costed (opening stock with no cost).
      id: 'w-belt',
      businessId: 'wh',
      baseUnit: 'pc',
      displayUnit: 'piece',
      stockBase: '5',
      avgCostBase: '0',
    },
    {
      id: 'w-socks',
      businessId: 'wh',
      baseUnit: 'pc',
      displayUnit: 'piece',
      stockBase: '50',
      avgCostBase: '30',
      trackStock: false,
    },
    {
      id: 's-kurta-m',
      businessId: 'st',
      baseUnit: seed.destUnit ?? 'pc',
      displayUnit: 'piece',
      stockBase: '2',
      avgCostBase: '500',
    },
    {
      id: 'g-other',
      businessId: 'gj',
      baseUnit: 'pc',
      displayUnit: 'piece',
      stockBase: '0',
    },
    {
      id: 'm-kurta-m',
      businessId: 'mh',
      baseUnit: 'pc',
      displayUnit: 'piece',
      stockBase: '0',
    },
  ];
}

/** The variant links at the stores (kurta / v-m). */
const SEED_RECIPES: FakeRecipe[] = [
  {
    id: 'r-s-m',
    businessId: 'st',
    ownerType: 'catalog_option',
    menuItemId: 'kurta',
    optionId: 'v-m',
    mode: 'base',
    lines: [{ inventoryItemId: 's-kurta-m', qtyBase: '1' }],
  },
  {
    id: 'r-g-m',
    businessId: 'gj',
    ownerType: 'catalog_option',
    menuItemId: 'kurta',
    optionId: 'v-m',
    mode: 'base',
    lines: [{ inventoryItemId: 'g-other', qtyBase: '1' }],
  },
  {
    id: 'r-m-m',
    businessId: 'mh',
    ownerType: 'catalog_option',
    menuItemId: 'kurta',
    optionId: 'v-m',
    mode: 'base',
    lines: [{ inventoryItemId: 'm-kurta-m', qtyBase: '1' }],
  },
];

/** The fake's transfer rows and its id counter. */
interface FakeState {
  transfers: any[];
  lines: any[];
  receipts: any[];
  outbox: any[];
  audits: any[];
  id: (prefix: string) => string;
}

function newFakeState(): FakeState {
  let n = 0;
  return {
    transfers: [],
    lines: [],
    receipts: [],
    outbox: [],
    audits: [],
    id: (p: string) => `${p}-${++n}`,
  };
}

const TRANSFER_DEFAULTS = {
  status: 'requested',
  note: null,
  approvedBy: null,
  approvedAt: null,
  dispatchKey: null,
  dispatchHash: null,
  dispatchedBy: null,
  dispatchedByName: null,
  dispatchedAt: null,
  challanNumber: null,
  challanFinancialYear: null,
  challanDate: null,
  gstin: null,
  valueSent: '0',
  valueReceived: '0',
  valueShort: '0',
  valueExcess: '0',
  valueDamaged: '0',
  valueRounding: '0',
  receiptCount: 0,
  closedAt: null,
  closedBy: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  documentKind: 'challan',
  toGstin: null,
  invoiceNumber: null,
  invoiceFinancialYear: null,
  invoiceDate: null,
  valuation: null,
  supplyType: null,
  placeOfSupply: null,
  taxableValue: '0',
  cgstAmount: '0',
  sgstAmount: '0',
  igstAmount: '0',
  invoiceTotal: '0',
  itcCgst: '0',
  itcSgst: '0',
  itcIgst: '0',
  itcBookedAt: null,
  creditNoteTaxable: '0',
  creditNoteCgst: '0',
  creditNoteSgst: '0',
  creditNoteIgst: '0',
  creditNoteTotal: '0',
  creditNoteNumber: null,
  creditNoteFinancialYear: null,
  creditNoteDate: null,
  creditNoteKey: null,
  creditNoteHash: null,
  creditNoteIssuedBy: null,
  creditNoteIssuedAt: null,
};

const LINE_DEFAULTS = {
  toItemId: null,
  qtySentBase: null,
  unitCostBase: null,
  valueSent: '0',
  qtyReceivedBase: '0',
  qtyDamagedBase: '0',
  qtyShortBase: '0',
  qtyExcessBase: '0',
  valueReceived: '0',
  valueShort: '0',
  valueExcess: '0',
  valueDamaged: '0',
  valueRounding: '0',
  gstRate: '0',
  taxableValue: '0',
  cgstAmount: '0',
  sgstAmount: '0',
  igstAmount: '0',
  cnTaxable: '0',
  cnCgst: '0',
  cnSgst: '0',
  cnIgst: '0',
};

/** A row as Prisma returns it (decimals, includes) and an update applier. */
function rowHelpers(state: FakeState) {
  const { lines, receipts } = state;
  const shape = (t: any, include?: any) => {
    const head = decs(t, DEC_HEAD);
    if (include?.lines) {
      head.lines = lines
        .filter((l) => l.transferId === t.id)
        .sort((a, b) => a.lineNo - b.lineNo)
        .map((l) => decs(l, DEC_LINE));
    }
    if (include?.receipts) {
      head.receipts = receipts
        .filter((r) => r.transferId === t.id)
        .map((r) => ({ ...r, value: D(r.value) }));
    }
    if (include?._count) {
      head._count = {
        lines: lines.filter((l) => l.transferId === t.id).length,
      };
    }
    return head;
  };
  const apply = (row: any, data: any) => {
    for (const [k, v] of Object.entries(data)) {
      if (isIncrement(v)) {
        row[k] = D(row[k] ?? 0)
          .add(D(v.increment))
          .toString();
      } else row[k] = v;
    }
  };

  return { shape, apply };
}

function fakeTransferTable(
  client: any,
  state: FakeState,
  shape: (t: any, include?: any) => any,
  apply: (row: any, data: any) => void,
) {
  const { transfers } = state;
  client.business.findMany = jest.fn(async ({ where }: any) =>
    OUTLETS.filter((o) => matches(o, where)).map((o) => ({ ...o })),
  );
  client.business.findUnique = jest.fn(
    async ({ where }: any) => OUTLETS.find((o) => o.id === where.id) ?? null,
  );
  client.stockTransfer = {
    findFirst: jest.fn(async ({ where, include, select }: any) => {
      const t = transfers.find((r) => matches(r, where));
      if (!t) return null;
      return shape(t, include ?? (select?.lines ? { lines: true } : undefined));
    }),
    findMany: jest.fn(async ({ where, include }: any) =>
      transfers.filter((r) => matches(r, where)).map((t) => shape(t, include)),
    ),
    count: jest.fn(
      async ({ where }: any) =>
        transfers.filter((r) => matches(r, where)).length,
    ),
    create: jest.fn(async ({ data }: any) => createTransferRow(state, data)),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = transfers.filter((r) => matches(r, where));
      for (const r of hit) apply(r, data);
      return { count: hit.length };
    }),
  };
}

function fakeReceivingTables(
  client: any,
  state: FakeState,
  apply: (row: any, data: any) => void,
) {
  const { lines, audits } = state;
  client.stockTransferLine = {
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = lines.filter((r) => matches(r, where));
      for (const r of hit) apply(r, data);
      return { count: hit.length };
    }),
  };
  client.stockTransferReceipt = fakeReceipts(state);
  client.accountingOutbox = fakeOutbox(state);
  client.auditLog = {
    create: jest.fn(async ({ data }: any) => audits.push(data)),
  };
}

/** `stockTransfer.create`: the header and its nested lines (unique create key). */
function createTransferRow(state: FakeState, data: any) {
  const { transfers, lines, id } = state;
  const { lines: nested, ...rest } = data;
  if (transfers.some((t) => sameCreateKey(t, rest))) throw uniqueViolation();
  const t = {
    id: id('tr'),
    ...TRANSFER_DEFAULTS,
    createdAt: new Date(),
    ...rest,
  };
  transfers.push(t);
  for (const l of nested?.create ?? []) {
    lines.push({ id: id('ln'), transferId: t.id, ...LINE_DEFAULTS, ...l });
  }
  return { id: t.id };
}

const sameCreateKey = (a: any, b: any) =>
  a.createdInBusinessId === b.createdInBusinessId &&
  a.createKey === b.createKey;

/** Receipts, unique per (outlet, idempotency key). */
function fakeReceipts(state: FakeState) {
  const { receipts, id } = state;
  return {
    findFirst: jest.fn(
      async ({ where }: any) => receipts.find((r) => matches(r, where)) ?? null,
    ),
    create: jest.fn(async ({ data }: any) => {
      if (receipts.some((r) => sameReceiptKey(r, data)))
        throw uniqueViolation();
      const r = { id: id('rc'), receivedAt: new Date(), ...data };
      receipts.push(r);
      return r;
    }),
  };
}

const sameReceiptKey = (a: any, b: any) =>
  a.businessId === b.businessId && a.idempotencyKey === b.idempotencyKey;

/** The accounting outbox: one row per (outlet, doc, version). */
function fakeOutbox(state: FakeState) {
  const { outbox } = state;
  return {
    createMany: jest.fn(async ({ data }: any) => {
      for (const d of data) {
        if (!outbox.some((o) => sameOutboxRow(o, d))) outbox.push(d);
      }
      return { count: data.length };
    }),
  };
}

const sameOutboxRow = (a: any, b: any) =>
  a.businessId === b.businessId &&
  a.docId === b.docId &&
  a.version === b.version;

/** One challan/invoice counter per outlet and series; every outlet covered. */
function mockNumberingAndCoverage() {
  // One counter per outlet and series (the source's own, as on the GSTIN).
  const counters = new Map<string, number>();
  const MARK: Record<string, string> = {
    delivery_challan: 'T',
    transfer_invoice: 'B',
    credit_note: 'C',
  };
  tax.issueGstNoteNumberInTx.mockImplementation(
    async (_tx: unknown, biz: string, kind: string) => {
      const key = `${biz}|${kind}`;
      const n = (counters.get(key) ?? 0) + 1;
      counters.set(key, n);
      return {
        number: `${biz.toUpperCase()}2627/${MARK[kind]}${String(n).padStart(6, '0')}`,
        financialYear: '2026-27',
      };
    },
  );
  billing.outletCoverage.mockImplementation(
    async (_p: unknown, ids: string[]) =>
      new Map(
        ids.map((i) => [
          i,
          {
            businessId: i,
            state: 'covered',
            via: 'grant',
            scope: 'franchise',
            graceUntil: null,
          },
        ]),
      ),
  );
}

export function setup(
  seed: { srcStock?: string; destUnit?: string; destRecipe?: boolean } = {},
) {
  const fake = createFakeStockDb({
    items: seedItems(seed),
    recipes: seed.destRecipe === false ? [] : SEED_RECIPES,
  });
  const client = fake.client;
  const state = newFakeState();
  const { transfers, lines, receipts, outbox, audits } = state;

  const { shape, apply } = rowHelpers(state);

  fakeTransferTable(client, state, shape, apply);
  fakeReceivingTables(client, state, apply);

  mockNumberingAndCoverage();
  const availability = { recompute: jest.fn(async () => []) };
  const events = { emit: jest.fn() };
  const pdf = { render: jest.fn(async () => Buffer.from('%PDF')) };
  const service = new TransferService(
    client,
    availability as never,
    events as never,
    pdf as never,
  );
  const ledger = async () => fake.ledger;
  const item = async (iid: string, biz: string) =>
    client.inventoryItem.findFirst({ where: { id: iid, businessId: biz } });
  return {
    fake,
    client,
    service,
    transfers,
    lines,
    receipts,
    outbox,
    audits,
    ledger,
    item,
    availability,
  };
}

export const manager = (userId = 'u-mgr') => ({
  userId,
  name: 'Asha',
  role: 'manager',
});

/** A warehouse → store transfer of `qty` kurtas (catalog variant line), dispatched. */
export async function dispatched(
  env: ReturnType<typeof setup>,
  qty = 6,
  opts: { createAtDestination?: boolean } = {},
) {
  const { transfer } = await env.service.create(
    'wh',
    {
      fromBusinessId: 'wh',
      toBusinessId: 'st',
      lines: [{ inventoryItemId: 'w-kurta-m', qty }],
      idempotencyKey: `k-create-${qty}`,
    },
    manager(),
  );
  // As a catalog variant line, the way RX-03 resolves POs.
  env.lines[0].catalogItemId = 'kurta';
  env.lines[0].variantId = 'v-m';
  await env.service.dispatch(
    'wh',
    transfer.id,
    { idempotencyKey: 'k-dispatch', ...opts },
    manager(),
  );
  return transfer.id;
}

/** A Prisma `{ increment }` update value. */
function isIncrement(v: unknown): v is { increment: unknown } {
  return !!v && typeof v === 'object' && 'increment' in v;
}
