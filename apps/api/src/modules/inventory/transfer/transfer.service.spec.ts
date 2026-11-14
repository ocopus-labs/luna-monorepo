/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/unbound-method, @typescript-eslint/require-await -- hand-built prisma fake */
import { Prisma } from '@prisma/client';
import {
  createFakeStockDb,
  matches,
} from '../../../../test/helpers/fake-stock-db';
import { TransferService } from './transfer.service';
import { BUSINESS_ROLES_KEY } from 'src/lib/common';
import { canManageTransfers } from '@ocopus/domain';
import { TransferController, TRANSFER_MANAGERS } from './transfer.controller';

jest.mock('src/modules/catalog', () => ({
  withCatalogScope: jest.requireActual<{ withCatalogScope: unknown }>(
    'src/modules/catalog',
  ).withCatalogScope,
  readPricingMenu: jest.fn(async () => ({ items: [] })),
}));
jest.mock('src/modules/tax', () => ({
  issueGstNoteNumberInTx: jest.fn(),
}));
jest.mock('src/lib/billing', () => {
  const actual = jest.requireActual('src/lib/billing');
  return {
    ...actual,
    outletCoverage: jest.fn(),
    // CQ-24: partnersOf reads each partner's plan state (Enterprise here;
    // toggles from `featuresOf`, every outlet on by default).
    loadGuestFeatureState: jest.fn(
      async (_c: unknown, _p: unknown, id: string) =>
        jest
          .requireActual('src/lib/billing/guest-feature.testing')
          .grantedGuestAccess(
            featuresOff.has(id) ? { enabledFeatures: ['inventory'] } : {},
          ),
    ),
  };
});
/** CQ-24: outlets whose `stock-transfers` toggle is off in a test. */
const featuresOff = new Set<string>();

// eslint-disable-next-line @typescript-eslint/no-require-imports
const tax = require('src/modules/tax');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const billing = require('src/lib/billing');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const catalog = require('src/modules/catalog');

const D = (v: unknown) => new Prisma.Decimal(v as string);
const G = '27AAACR5055K1Z7';
// A valid Gujarat GSTIN of the same PAN (another registration: RX-11).
const G2 = '24AAACR5055K1ZD';
// A second Maharashtra registration of the same PAN (s.25(2)).
const G3 = '27AAACR5055K2Z6';
const settings = (gstin: string | null) => ({
  tax: gstin ? { regime: 'gst_india', registrationNumber: gstin } : {},
});

const OUTLETS = [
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

function decs(row: Record<string, any>, keys: string[]) {
  const out = { ...row };
  for (const k of keys) out[k] = row[k] == null ? null : D(row[k]);
  return out;
}

function uniqueViolation() {
  return Object.assign(new Error('unique'), { code: 'P2002' });
}

function setup(
  seed: { srcStock?: string; destUnit?: string; destRecipe?: boolean } = {},
) {
  const fake = createFakeStockDb({
    items: [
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
    ],
    recipes:
      seed.destRecipe === false
        ? []
        : [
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
          ],
  });
  const client = fake.client;
  const transfers: any[] = [];
  const lines: any[] = [];
  const receipts: any[] = [];
  const outbox: any[] = [];
  const audits: any[] = [];
  let n = 0;
  const id = (p: string) => `${p}-${++n}`;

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
      if (v && typeof v === 'object' && 'increment' in (v as any)) {
        row[k] = D(row[k] ?? 0)
          .add(D((v as any).increment))
          .toString();
      } else row[k] = v;
    }
  };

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
    create: jest.fn(async ({ data }: any) => {
      const { lines: nested, ...rest } = data;
      if (
        transfers.some(
          (t) =>
            t.createdInBusinessId === rest.createdInBusinessId &&
            t.createKey === rest.createKey,
        )
      ) {
        throw uniqueViolation();
      }
      const t = {
        id: id('tr'),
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
        createdAt: new Date(),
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
        ...rest,
      };
      transfers.push(t);
      for (const l of nested?.create ?? []) {
        lines.push({
          id: id('ln'),
          transferId: t.id,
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
          ...l,
        });
      }
      return { id: t.id };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = transfers.filter((r) => matches(r, where));
      for (const r of hit) apply(r, data);
      return { count: hit.length };
    }),
  };
  client.stockTransferLine = {
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = lines.filter((r) => matches(r, where));
      for (const r of hit) apply(r, data);
      return { count: hit.length };
    }),
  };
  client.stockTransferReceipt = {
    findFirst: jest.fn(
      async ({ where }: any) => receipts.find((r) => matches(r, where)) ?? null,
    ),
    create: jest.fn(async ({ data }: any) => {
      if (
        receipts.some(
          (r) =>
            r.businessId === data.businessId &&
            r.idempotencyKey === data.idempotencyKey,
        )
      ) {
        throw uniqueViolation();
      }
      const r = { id: id('rc'), receivedAt: new Date(), ...data };
      receipts.push(r);
      return r;
    }),
  };
  client.accountingOutbox = {
    createMany: jest.fn(async ({ data }: any) => {
      for (const d of data) {
        if (
          !outbox.some(
            (o) =>
              o.businessId === d.businessId &&
              o.docId === d.docId &&
              o.version === d.version,
          )
        ) {
          outbox.push(d);
        }
      }
      return { count: data.length };
    }),
  };
  client.auditLog = {
    create: jest.fn(async ({ data }: any) => audits.push(data)),
  };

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
          { businessId: i, state: 'covered', via: 'grant', graceUntil: null },
        ]),
      ),
  );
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

const manager = (userId = 'u-mgr') => ({
  userId,
  name: 'Asha',
  role: 'manager',
});

/** A warehouse → store transfer of `qty` kurtas (catalog variant line), dispatched. */
async function dispatched(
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

describe('TransferService (RX-09)', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('roles', () => {
    it('STAFF never works transfers (controller roles and the domain rule)', () => {
      expect(TRANSFER_MANAGERS).not.toContain('staff');
      expect(canManageTransfers('staff')).toBe(false);
      expect(canManageTransfers('accountant')).toBe(false);
      expect(canManageTransfers('manager')).toBe(true);
      for (const handler of [
        'create',
        'approve',
        'cancel',
        'dispatch',
        'receive',
      ] as const) {
        const roles = Reflect.getMetadata(
          BUSINESS_ROLES_KEY,
          TransferController.prototype[handler],
        ) as string[];
        expect(roles).not.toContain('staff');
        expect(roles).not.toContain('accountant');
      }
    });
  });

  describe('create', () => {
    it('a source manager creates it approved, resolved to its own stock item', async () => {
      const env = setup();
      const { transfer } = await env.service.create(
        'wh',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 3 }],
          idempotencyKey: 'k1',
        },
        manager(),
      );
      expect(transfer).toMatchObject({
        status: 'approved',
        side: 'source',
        createdBy: 'source',
      });
      expect(transfer.lines[0]).toMatchObject({
        fromItemId: 'w-kurta-m',
        qtyRequested: '3.000',
        baseUnit: 'pc',
      });
      // Coverage is checked on BOTH outlets.
      expect(billing.outletCoverage).toHaveBeenCalledWith(expect.anything(), [
        'wh',
        'st',
      ]);
    });

    it('a retry with the same key returns the first transfer; another body is refused', async () => {
      const env = setup();
      const dto = {
        fromBusinessId: 'wh',
        toBusinessId: 'st',
        lines: [{ inventoryItemId: 'w-kurta-m', qty: 3 }],
        idempotencyKey: 'k1',
      };
      const a = await env.service.create('wh', dto, manager());
      const b = await env.service.create('wh', { ...dto }, manager());
      expect(b.idempotentReplay).toBe(true);
      expect(b.transfer.id).toBe(a.transfer.id);
      expect(env.transfers).toHaveLength(1);
      await expect(
        env.service.create(
          'wh',
          { ...dto, lines: [{ inventoryItemId: 'w-kurta-m', qty: 4 }] },
          manager(),
        ),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    });

    it('RX-51: opts.inTx runs inside the transaction with the new id and each line’s number + source item; not on replay', async () => {
      const env = setup();
      // Track whether we are inside the transfer's $transaction.
      let depth = 0;
      const inner = env.client.$transaction.getMockImplementation()!;
      env.client.$transaction.mockImplementation(async (arg: any) => {
        depth++;
        try {
          return await inner(arg);
        } finally {
          depth--;
        }
      });
      const seen: any[] = [];
      const inTx = jest.fn(async (tx: unknown, id: string, lines: unknown) => {
        seen.push({
          inside: depth > 0,
          tx,
          id,
          lines,
          transferRows: env.transfers.length,
          audited: env.audits.some(
            (a: any) => a.action === 'inventory.transfer_created',
          ),
        });
      });
      const dto = {
        fromBusinessId: 'wh',
        toBusinessId: 'st',
        lines: [
          { inventoryItemId: 'w-kurta-m', qty: 3 },
          { inventoryItemId: 'w-belt', qty: 1 },
        ],
        idempotencyKey: 'k-rx51',
      };
      const { transfer } = await env.service.create('wh', dto, manager(), {
        inTx,
      });
      expect(inTx).toHaveBeenCalledTimes(1);
      expect(seen[0]).toMatchObject({
        inside: true,
        id: transfer.id,
        lines: [
          { lineNo: 1, fromItemId: 'w-kurta-m' },
          { lineNo: 2, fromItemId: 'w-belt' },
        ],
        // Called after the transfer row and its audit row are written.
        transferRows: 1,
        audited: true,
      });
      // The transaction client, not some other handle.
      expect(seen[0].tx).toBe(env.client);

      // An idempotent replay never calls it again.
      const again = await env.service.create('wh', { ...dto }, manager(), {
        inTx,
      });
      expect(again.idempotentReplay).toBe(true);
      expect(inTx).toHaveBeenCalledTimes(1);
    });

    it('RX-51: a throw from opts.inTx rejects create', async () => {
      const env = setup();
      const boom = new Error('link row refused');
      const inTx = jest.fn(async () => {
        throw boom;
      });
      await expect(
        env.service.create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [{ inventoryItemId: 'w-kurta-m', qty: 3 }],
            idempotencyKey: 'k-rx51-fail',
          },
          manager(),
          { inTx },
        ),
      ).rejects.toBe(boom);
      expect(inTx).toHaveBeenCalledTimes(1);
    });

    it('RX-51: opts.inTx from the destination is 403 TRANSFER_WRONG_SIDE before any write', async () => {
      const env = setup();
      const inTx = jest.fn(async () => undefined);
      await expect(
        env.service.create(
          'st',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [{ inventoryItemId: 'w-kurta-m', qty: 2 }],
            idempotencyKey: 'k-rx51-dest',
          },
          manager('u-store'),
          { inTx },
        ),
      ).rejects.toMatchObject({
        status: 403,
        response: {
          code: 'TRANSFER_WRONG_SIDE',
          details: { side: 'destination' },
        },
      });
      expect(inTx).not.toHaveBeenCalled();
      expect(env.client.$transaction).not.toHaveBeenCalled();
      expect(env.transfers).toHaveLength(0);
      expect(env.audits).toHaveLength(0);
    });

    it.each([
      ['xx', 404, 'TRANSFER_PARTNER_NOT_FOUND'],
      ['nobody', 404, 'TRANSFER_PARTNER_NOT_FOUND'],
      ['fz', 409, 'TRANSFER_NEEDS_SALE'],
      ['nr', 404, 'TRANSFER_PARTNER_NOT_FOUND'],
      ['wh', 400, 'TRANSFER_SAME_OUTLET'],
    ])('to %s → %i %s', async (to, status, code) => {
      const env = setup();
      const err = await env.service
        .create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: to,
            lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
            idempotencyKey: 'k',
          },
          manager(),
        )
        .catch((e) => e);
      expect(err.getStatus()).toBe(status);
      expect(err.response.code).toBe(code);
      expect(env.transfers).toHaveLength(0);
    });

    it('refuses when either outlet is not on Enterprise coverage (403 FEATURE_NOT_IN_PLAN)', async () => {
      const env = setup();
      billing.outletCoverage.mockImplementation(
        async (_p: unknown, ids: string[]) =>
          new Map(
            ids.map((i) => [
              i,
              {
                businessId: i,
                state: i === 'st' ? 'grace' : 'covered',
                via: null,
                graceUntil: null,
              },
            ]),
          ),
      );
      await expect(
        env.service.create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
            idempotencyKey: 'k',
          },
          manager(),
        ),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
    });

    it('refuses a transfer that does not start or end here, an untracked item and a duplicate line', async () => {
      const env = setup();
      await expect(
        env.service.create(
          'fz',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
            idempotencyKey: 'k',
          },
          manager(),
        ),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_WRONG_SIDE' } });
      await expect(
        env.service.create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [{ inventoryItemId: 'w-socks', qty: 1 }],
            idempotencyKey: 'k',
          },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_ITEM_NOT_TRACKED' },
      });
      await expect(
        env.service.create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [
              { inventoryItemId: 'w-kurta-m', qty: 1 },
              { inventoryItemId: 'w-kurta-m', qty: 2 },
            ],
            idempotencyKey: 'k',
          },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_LINE_INVALID',
          details: { reason: 'duplicate' },
        },
      });
      // Another outlet's stock item is never resolved as the source's.
      await expect(
        env.service.create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [{ inventoryItemId: 's-kurta-m', qty: 1 }],
            idempotencyKey: 'k',
          },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_LINE_INVALID',
          details: { reason: 'unknown_item' },
        },
      });
    });

    it('resolves a catalog variant line through its stock link (CAT-9)', async () => {
      const env = setup();
      catalog.readPricingMenu.mockResolvedValueOnce({
        items: [
          {
            id: 'kurta',
            name: 'Kurta',
            taxCode: '6211',
            variantAxes: [{ key: 'size', label: 'Size' }],
            variants: [{ id: 'v-m', values: { size: 'M' } }],
          },
        ],
      });
      env.client.recipe.findMany = jest.fn(async () => [
        {
          ownerType: 'catalog_option',
          menuItemId: 'kurta',
          optionId: 'v-m',
          lines: [{ inventoryItemId: 'w-kurta-m' }],
        },
      ]);
      const { transfer } = await env.service.create(
        'wh',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ catalogItemId: 'kurta', variantId: 'v-m', qty: 2 }],
          idempotencyKey: 'k',
        },
        manager(),
      );
      expect(transfer.lines[0]).toMatchObject({
        name: 'Kurta · M',
        hsnCode: '6211',
        catalogItemId: 'kurta',
        variantId: 'v-m',
        fromItemId: 'w-kurta-m',
      });
    });

    it('RX-39: an unlinked brand variant is linked only when the source creates the transfer', async () => {
      const kurta = {
        items: [
          {
            id: 'kurta',
            name: 'Kurta',
            variantAxes: [{ key: 'size', label: 'Size' }],
            variants: [{ id: 'v-l', values: { size: 'L' } }],
          },
        ],
      };
      const probes = (env: ReturnType<typeof setup>) =>
        (env.client.$queryRaw as jest.Mock).mock.calls.filter(([q]) =>
          String((q as { sql?: string }).sql ?? '').includes(
            'FROM catalog_variants v',
          ),
        );
      const body = {
        fromBusinessId: 'wh',
        toBusinessId: 'st',
        lines: [{ catalogItemId: 'kurta', variantId: 'v-l', qty: 1 }],
        idempotencyKey: 'k',
      };
      // The destination asks: nothing is written at the source; the line
      // is refused as unlinked there.
      const dest = setup();
      // CQ-24: the asker's own catalog first (its SKUs), then the source's.
      catalog.readPricingMenu
        .mockResolvedValueOnce(kurta)
        .mockResolvedValueOnce(kurta);
      await expect(
        dest.service.create('st', body, manager('u-store')),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_LINE_NO_STOCK_LINK' },
      });
      expect(probes(dest)).toHaveLength(0);
      // The source creates it: the source's brand variants are probed (the
      // fake holds no brand catalog, so the line stays unlinked).
      const src = setup();
      catalog.readPricingMenu.mockResolvedValueOnce(kurta);
      await expect(
        src.service.create('wh', body, manager()),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_LINE_NO_STOCK_LINK' },
      });
      expect(probes(src)).toHaveLength(1);
      expect((probes(src)[0][0] as { values: unknown[] }).values).toContain(
        'wh',
      );
    });

    it('a destination asks (requested); only the source approves and dispatches', async () => {
      const env = setup();
      const { transfer } = await env.service.create(
        'st',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 2 }],
          idempotencyKey: 'k',
        },
        manager('u-store'),
      );
      expect(transfer).toMatchObject({
        status: 'requested',
        side: 'destination',
        createdBy: 'destination',
      });
      await expect(
        env.service.approve(
          'st',
          transfer.id,
          { idempotencyKey: 'a' },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_WRONG_SIDE' },
      });
      await expect(
        env.service.dispatch(
          'wh',
          transfer.id,
          { idempotencyKey: 'd' },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_WRONG_STATUS' },
      });
      const ok = await env.service.approve(
        'wh',
        transfer.id,
        { idempotencyKey: 'a' },
        manager(),
      );
      expect(ok.transfer.status).toBe('approved');
      const again = await env.service.approve(
        'wh',
        transfer.id,
        { idempotencyKey: 'a' },
        manager(),
      );
      expect(again.idempotentReplay).toBe(true);
    });

    it('another outlet never reads it (404)', async () => {
      const env = setup();
      const id = await dispatched(env);
      await expect(
        env.service.get('xx', id, 'restaurant_owner'),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_NOT_FOUND' } });
      await expect(
        env.service.get('fz', id, 'restaurant_owner'),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_NOT_FOUND' } });
      const list = await env.service.list(
        'xx',
        { limit: 20, offset: 0 },
        'restaurant_owner',
      );
      expect(list.total).toBe(0);
    });
  });

  describe('dispatch', () => {
    it('posts transfer_out at the source WAC, issues the challan and enqueues the books, in one transaction', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const t = await env.service.get('wh', id, 'manager');
      expect(t).toMatchObject({
        status: 'in_transit',
        challanNumber: 'WH2627/T000001',
        gstin: G,
        valueSent: '2400.00',
      });
      expect(t.lines[0]).toMatchObject({
        qtySent: '6.000',
        unitCost: '400.000000',
        valueSent: '2400.00',
      });
      const rows = await env.ledger();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        businessId: 'wh',
        kind: 'transfer_out',
        sourceType: 'transfer_line',
        qtyBase: '-6.000',
        value: '-2400.00',
      });
      expect((await env.item('w-kurta-m', 'wh')).stockBase.toFixed(3)).toBe(
        '4.000',
      );
      expect(env.outbox).toEqual([
        {
          businessId: 'wh',
          docType: 'transfer_challan',
          docId: id,
          version: 1,
        },
      ]);
      expect(env.client.$transaction).toHaveBeenCalled();
      expect(env.availability.recompute).toHaveBeenCalledWith(
        expect.anything(),
        'wh',
        { inventoryItemIds: ['w-kurta-m'] },
        expect.any(Number),
      );
    });

    it('a retry posts once; a second key is refused', async () => {
      const env = setup();
      const id = await dispatched(env);
      const again = await env.service.dispatch(
        'wh',
        id,
        { idempotencyKey: 'k-dispatch' },
        manager(),
      );
      expect(again.idempotentReplay).toBe(true);
      expect(await env.ledger()).toHaveLength(1);
      expect(tax.issueGstNoteNumberInTx).toHaveBeenCalledTimes(1);
      await expect(
        env.service.dispatch('wh', id, { idempotencyKey: 'other' }, manager()),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_WRONG_STATUS' },
      });
      await expect(
        env.service.dispatch(
          'wh',
          id,
          {
            idempotencyKey: 'k-dispatch',
            lines: [{ lineId: env.lines[0].id, qty: 1 }],
          },
          manager(),
        ),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    });

    it('never sends more than is on hand (422 STOCK_WOULD_GO_NEGATIVE), and nothing is written', async () => {
      const env = setup({ srcStock: '3' });
      const { transfer } = await env.service.create(
        'wh',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 6 }],
          idempotencyKey: 'k',
        },
        manager(),
      );
      await expect(
        env.service.dispatch(
          'wh',
          transfer.id,
          { idempotencyKey: 'd', createAtDestination: true },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: { code: 'STOCK_WOULD_GO_NEGATIVE' },
      });
      expect(env.outbox).toHaveLength(0);
    });

    it('re-checks the GSTIN at dispatch (409 TRANSFER_NEEDS_GSTIN when one side lost it)', async () => {
      const env = setup();
      const { transfer } = await env.service.create(
        'wh',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
          idempotencyKey: 'k',
        },
        manager(),
      );
      const st = OUTLETS.find((o) => o.id === 'st');
      const before = st.settings;
      st.settings = settings(null);
      try {
        await expect(
          env.service.dispatch(
            'wh',
            transfer.id,
            { idempotencyKey: 'd' },
            manager(),
          ),
        ).rejects.toMatchObject({
          response: { code: 'TRANSFER_NEEDS_GSTIN' },
        });
      } finally {
        st.settings = before;
      }
    });

    it('sends less than asked per line, never more', async () => {
      const env = setup();
      const { transfer } = await env.service.create(
        'wh',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 4 }],
          idempotencyKey: 'k',
        },
        manager(),
      );
      const lineId = env.lines[0].id;
      await expect(
        env.service.dispatch(
          'wh',
          transfer.id,
          {
            idempotencyKey: 'd',
            lines: [{ lineId, qty: 5 }],
            createAtDestination: true,
          },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: { details: { reason: 'over_requested' } },
      });
      const ok = await env.service.dispatch(
        'wh',
        transfer.id,
        {
          idempotencyKey: 'd2',
          lines: [{ lineId, qty: 3 }],
          createAtDestination: true,
        },
        manager(),
      );
      expect(ok.transfer.lines[0]).toMatchObject({
        qtySent: '3.000',
        valueSent: '1200.00',
      });
    });

    it('cannot be cancelled once in transit', async () => {
      const env = setup();
      const id = await dispatched(env);
      await expect(
        env.service.cancel('st', id, { idempotencyKey: 'c' }, manager()),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_WRONG_STATUS' },
      });
    });
  });

  describe('receive', () => {
    it('partial then full: transfer_in at the dispatched cost, WAC blends at the destination, damaged kept out', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const lineId = env.lines[0].id;
      const first = await env.service.receive(
        'st',
        id,
        { idempotencyKey: 'r1', lines: [{ lineId, qtyReceived: 4 }] },
        manager('u-store'),
      );
      expect(first.transfer.status).toBe('partially_received');
      let s = await env.item('s-kurta-m', 'st');
      expect(s.stockBase.toFixed(3)).toBe('6.000');
      // (2 × 500 + 4 × 400) / 6
      expect(s.avgCostBase.toFixed(6)).toBe('433.333333');
      expect(env.outbox).toContainEqual({
        businessId: 'st',
        docType: 'transfer_challan',
        docId: id,
        version: 1,
      });

      const second = await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r2',
          lines: [{ lineId, qtyReceived: 1, qtyDamaged: 1 }],
        },
        manager('u-store'),
      );
      expect(second.transfer).toMatchObject({
        status: 'received',
        valueReceived: '2000.00',
        valueDamaged: '400.00',
        valueShort: '0.00',
        valueExcess: '0.00',
      });
      expect(second.transfer.lines[0]).toMatchObject({
        qtyReceived: '5.000',
        qtyDamaged: '1.000',
        qtyShort: '0.000',
        toItemId: 's-kurta-m',
        fromItemId: null,
      });
      s = await env.item('s-kurta-m', 'st');
      expect(s.stockBase.toFixed(3)).toBe('7.000');
      const ins = (await env.ledger()).filter(
        (r: any) => r.kind === 'transfer_in',
      );
      expect(ins).toHaveLength(2);
      expect(
        ins.every(
          (r: any) => r.businessId === 'st' && r.unitCostBase === '400.000000',
        ),
      ).toBe(true);
      // Nets to zero across the outlets: 2400 out = 2000 in + 400 damaged.
      expect(env.outbox).toContainEqual({
        businessId: 'st',
        docType: 'transfer_challan',
        docId: id,
        version: 2,
      });
    });

    it('keeps the destination last cost (a transfer is not a purchase)', async () => {
      const env = setup();
      env.fake.setItem('s-kurta-m', { lastCostBase: '510.000000' });
      const id = await dispatched(env, 6);
      await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r',
          lines: [{ lineId: env.lines[0].id, qtyReceived: 6 }],
        },
        manager('u-store'),
      );
      expect(env.fake.lastCostOf('s-kurta-m')).toBe('510.000000');
    });

    it('a double tap waiting on the lock replays instead of posting twice', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const dto = {
        idempotencyKey: 'r',
        lines: [{ lineId: env.lines[0].id, qtyReceived: 2 }],
      };
      await env.service.receive('st', id, dto, manager('u-store'));
      // The twin passed the check before the lock while the first was in flight.
      const real = env.client.stockTransferReceipt.findFirst;
      env.client.stockTransferReceipt.findFirst = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockImplementation(real);
      const twin = await env.service.receive(
        'st',
        id,
        { ...dto },
        manager('u-store'),
      );
      expect(twin.idempotentReplay).toBe(true);
      expect(
        (await env.ledger()).filter((r: any) => r.kind === 'transfer_in'),
      ).toHaveLength(1);
    });

    it('refuses an excess beyond twice what was sent', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      await expect(
        env.service.receive(
          'st',
          id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: env.lines[0].id, qtyReceived: 13 }],
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({
        response: { details: { reason: 'excess_too_large' } },
      });
    });

    it('closing short records and values the missing pieces', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const { transfer } = await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r',
          close: true,
          lines: [{ lineId: env.lines[0].id, qtyReceived: 5 }],
        },
        manager('u-store'),
      );
      expect(transfer).toMatchObject({
        status: 'received',
        valueShort: '400.00',
        valueReceived: '2000.00',
      });
      expect(transfer.lines[0]).toMatchObject({
        qtyShort: '1.000',
        valueShort: '400.00',
      });
    });

    it('an excess is received into stock and valued', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const { transfer } = await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r',
          lines: [{ lineId: env.lines[0].id, qtyReceived: 7 }],
        },
        manager('u-store'),
      );
      expect(transfer).toMatchObject({
        status: 'received',
        valueExcess: '400.00',
      });
      expect((await env.item('s-kurta-m', 'st')).stockBase.toFixed(3)).toBe(
        '9.000',
      );
    });

    it('a retry posts once; the key with another body is refused', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const dto = {
        idempotencyKey: 'r',
        lines: [{ lineId: env.lines[0].id, qtyReceived: 2 }],
      };
      await env.service.receive('st', id, dto, manager('u-store'));
      const again = await env.service.receive(
        'st',
        id,
        { ...dto },
        manager('u-store'),
      );
      expect(again.idempotentReplay).toBe(true);
      expect(
        (await env.ledger()).filter((r: any) => r.kind === 'transfer_in'),
      ).toHaveLength(1);
      await expect(
        env.service.receive(
          'st',
          id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: env.lines[0].id, qtyReceived: 3 }],
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    });

    it('only the destination receives, and only once dispatched', async () => {
      const env = setup();
      const id = await dispatched(env);
      await expect(
        env.service.receive(
          'wh',
          id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: env.lines[0].id, qtyReceived: 1 }],
          },
          manager(),
        ),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_WRONG_SIDE' } });
      const { transfer } = await env.service.create(
        'wh',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
          idempotencyKey: 'k2',
        },
        manager(),
      );
      await expect(
        env.service.receive(
          'st',
          transfer.id,
          { idempotencyKey: 'r2', lines: [] },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_WRONG_STATUS' } });
    });

    it('refuses a line with no stock item here, or another base unit', async () => {
      const env = setup({ destRecipe: false });
      const id = await dispatched(env, 6, { createAtDestination: true });
      await expect(
        env.service.receive(
          'st',
          id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: env.lines[0].id, qtyReceived: 1 }],
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSFER_LINE_NO_STOCK_LINK' },
      });

      // The unit changed at the destination after dispatch (which checks it).
      const env2 = setup();
      const id2 = await dispatched(env2);
      env2.fake.setItem('s-kurta-m', { baseUnit: 'g' });
      await expect(
        env2.service.receive(
          'st',
          id2,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: env2.lines[0].id, qtyReceived: 1 }],
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({ response: { code: 'TRANSFER_UNIT_MISMATCH' } });
      expect(
        (await env2.ledger()).filter((r: any) => r.kind === 'transfer_in'),
      ).toHaveLength(0);
    });

    it('falls back to the stock item with the same SKU', async () => {
      const env = setup({ destRecipe: false });
      const id = await dispatched(env, 6, { createAtDestination: true });
      // The fake gives each stock item its id as SKU.
      env.lines[0].sku = 'S-KURTA-M';
      const { transfer } = await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r',
          lines: [{ lineId: env.lines[0].id, qtyReceived: 6 }],
        },
        manager('u-store'),
      );
      expect(transfer.lines[0].toItemId).toBe('s-kurta-m');
    });

    it('re-checks the partner rule and coverage at receive', async () => {
      const env = setup();
      const id = await dispatched(env);
      const st = OUTLETS.find((o) => o.id === 'st');
      const owner = st.ownerId;
      const relation = st.franchiseRelation;
      // Sold to another owner as a franchisee while the goods were on the road.
      st.ownerId = 'o7';
      st.franchiseRelation = 'franchisee';
      try {
        await expect(
          env.service.receive(
            'st',
            id,
            {
              idempotencyKey: 'r',
              lines: [{ lineId: env.lines[0].id, qtyReceived: 1 }],
            },
            manager('u-store'),
          ),
        ).rejects.toMatchObject({ response: { code: 'TRANSFER_NEEDS_SALE' } });
      } finally {
        st.ownerId = owner;
        st.franchiseRelation = relation;
      }
      billing.outletCoverage.mockImplementation(
        async (_p: unknown, ids: string[]) =>
          new Map(
            ids.map((i) => [
              i,
              {
                businessId: i,
                state: i === 'st' ? 'uncovered' : 'covered',
                via: null,
                graceUntil: null,
              },
            ]),
          ),
      );
      await expect(
        env.service.receive(
          'st',
          id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: env.lines[0].id, qtyReceived: 1 }],
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({ response: { code: 'FEATURE_NOT_IN_PLAN' } });
      expect(
        (await env.ledger()).filter((r: any) => r.kind === 'transfer_in'),
      ).toHaveLength(0);
    });

    it('hides cost from roles that do not see it', async () => {
      const env = setup();
      const id = await dispatched(env);
      const t = await env.service.get('st', id, 'staff');
      expect(t.valueSent).toBeNull();
      expect(t.lines[0].unitCost).toBeNull();
    });
  });

  describe('documents', () => {
    it('the challan PDF and the e-way bill source (source only for the bill)', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const pdf = await env.service.challanPdf('st', id);
      expect(pdf.filename).toBe('WH2627-T000001.pdf');
      const src = await env.service.ewbSourceOf('wh', id);
      expect(src).toMatchObject({
        sourceKind: 'transfer',
        docType: 'CHL',
        subSupplyType: 5,
        docNumber: 'WH2627/T000001',
        value: '2400.00',
        interState: false,
      });
      expect(src.consigner.gstin).toBe(G);
      await expect(env.service.ewbSourceOf('st', id)).rejects.toMatchObject({
        response: { code: 'TRANSFER_WRONG_SIDE' },
      });
    });
  });

  describe('partners', () => {
    it('lists company outlets of the brand on the same GSTIN, never a franchisee or another brand', async () => {
      const env = setup();
      const { partners: list } = await env.service.partnersOf('wh');
      // RX-11: the outlets on the entity's other GSTINs move on an invoice.
      expect(list.map((p) => [p.id, p.document])).toEqual([
        ['st', 'challan'],
        ['gj', 'invoice'],
        ['mh', 'invoice'],
      ]);
    });
  });

  describe('stock elsewhere (RX-10)', () => {
    const kurta = {
      id: 'kurta',
      name: 'Kurta',
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [{ id: 'v-m', values: { size: 'M' } }],
    };

    it('reads a variant at the siblings: same entity only, quantities, another GSTIN on an invoice', async () => {
      const env = setup();
      catalog.readPricingMenu.mockResolvedValueOnce({ items: [kurta] });
      const r = await env.service.stockElsewhere('wh', {
        catalogItemId: 'kurta',
        variantId: 'v-m',
      });
      expect(r.name).toBe('Kurta · M');
      // Never the franchisee (a separate business) or another brand.
      expect(r.outlets.map((o) => o.id)).toEqual(['st', 'gj', 'mh']);
      const st = r.outlets.find((o) => o.id === 'st');
      expect(st).toEqual({
        id: 'st',
        name: 'ST',
        kind: 'store',
        onHand: '2.000',
        baseUnit: 'pc',
        transferable: true,
        byInvoice: false,
      });
      const gj = r.outlets.find((o) => o.id === 'gj');
      expect(gj).toMatchObject({
        onHand: '0.000',
        transferable: true,
        byInvoice: true,
      });
      // One registered, one not: listed (same entity), not transferable.
      const g = OUTLETS.find((o) => o.id === 'gj');
      const before = g.settings;
      g.settings = settings(null);
      try {
        catalog.readPricingMenu.mockResolvedValueOnce({ items: [kurta] });
        const again = await env.service.stockElsewhere('wh', {
          catalogItemId: 'kurta',
          variantId: 'v-m',
        });
        expect(again.outlets.find((o) => o.id === 'gj')).toMatchObject({
          transferable: false,
          byInvoice: false,
        });
      } finally {
        g.settings = before;
      }
      // Quantities only: nothing that looks like money.
      expect(JSON.stringify(r)).not.toMatch(/cost|value|avg/i);
    });

    it('places a stock item by its SKU when it is not linked to the catalog', async () => {
      const env = setup();
      const r = await env.service.stockElsewhere('st', {
        inventoryItemId: 's-kurta-m',
      });
      expect(r.sku).toBe('s-kurta-m');
      // The warehouse holds no item with that SKU.
      expect(r.outlets.find((o) => o.id === 'wh')).toMatchObject({
        kind: 'warehouse',
        onHand: null,
      });
    });

    it('leaves out an outlet that is not on Enterprise coverage', async () => {
      const env = setup();
      billing.outletCoverage.mockImplementation(
        async (_p: unknown, ids: string[]) =>
          new Map(
            ids.map((i) => [
              i,
              {
                businessId: i,
                state: i === 'gj' ? 'uncovered' : 'covered',
                graceUntil: null,
              },
            ]),
          ),
      );
      catalog.readPricingMenu.mockResolvedValueOnce({ items: [kurta] });
      const r = await env.service.stockElsewhere('wh', {
        catalogItemId: 'kurta',
        variantId: 'v-m',
      });
      expect(r.outlets.map((o) => o.id)).toEqual(['st', 'mh']);
    });

    it('a franchisee sees no company outlet, and a closing outlet reads no one', async () => {
      const env = setup();
      // Every sibling of the franchisee by brand is company-side (a sale): none listed.
      catalog.readPricingMenu.mockResolvedValueOnce({ items: [kurta] });
      const fz = await env.service.stockElsewhere('fz', {
        catalogItemId: 'kurta',
        variantId: 'v-m',
      });
      expect(fz.outlets).toEqual([]);
      const st = OUTLETS.find((o) => o.id === 'st')!;
      (st as { closingRequestedAt: Date | null }).closingRequestedAt =
        new Date();
      try {
        const r = await env.service.stockElsewhere('st', {
          inventoryItemId: 's-kurta-m',
        });
        expect(r.outlets).toEqual([]);
      } finally {
        (st as { closingRequestedAt: Date | null }).closingRequestedAt = null;
      }
    });

    it("refuses another outlet's stock item, and a query naming both or neither", async () => {
      const env = setup();
      await expect(
        env.service.stockElsewhere('wh', { inventoryItemId: 's-kurta-m' }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(env.service.stockElsewhere('wh', {})).rejects.toMatchObject({
        status: 400,
      });
      await expect(
        env.service.stockElsewhere('wh', {
          catalogItemId: 'kurta',
          inventoryItemId: 'w-kurta-m',
        }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        env.service.stockElsewhere('wh', { variantId: 'v-m' } as never),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('is open to STAFF (no money in it) but not to anyone outside the business roles', () => {
      const roles = Reflect.getMetadata(
        BUSINESS_ROLES_KEY,
        TransferController.prototype.stockElsewhere,
      ) as string[];
      expect(roles).toEqual(expect.arrayContaining(['staff', 'accountant']));
      expect(roles).toEqual(expect.arrayContaining([...TRANSFER_MANAGERS]));
    });
  });
});

// ── RX-11: inter-GSTIN transfer invoice ──────────────────────────────

const kurtaItem = (taxCode: string | null = '62044200') => ({
  id: 'kurta',
  name: 'Kurta',
  taxCode,
  variantAxes: [{ key: 'size', label: 'Size' }],
  variants: [{ id: 'v-m', values: { size: 'M' } }],
});

/** A warehouse → `to` transfer of `qty` kurtas (catalog line), dispatched. */
async function invoiced(
  env: ReturnType<typeof setup>,
  to: string,
  qty = 6,
  opts: { taxCode?: string | null; dispatch?: Record<string, unknown> } = {},
) {
  const { transfer } = await env.service.create(
    'wh',
    {
      fromBusinessId: 'wh',
      toBusinessId: to,
      lines: [{ inventoryItemId: 'w-kurta-m', qty }],
      idempotencyKey: `k-create-${to}-${qty}`,
    },
    manager(),
  );
  env.lines[env.lines.length - 1].catalogItemId = 'kurta';
  env.lines[env.lines.length - 1].variantId = 'v-m';
  catalog.readPricingMenu.mockResolvedValue({
    items: [kurtaItem(opts.taxCode === undefined ? '62044200' : opts.taxCode)],
  });
  await env.service.dispatch(
    'wh',
    transfer.id,
    { idempotencyKey: `k-dispatch-${to}`, ...(opts.dispatch ?? {}) },
    manager(),
  );
  return transfer.id;
}

describe('TransferService (CQ-24) transfers never strand goods', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    featuresOff.clear();
    catalog.readPricingMenu.mockResolvedValue({ items: [] });
  });

  /** A warehouse → store transfer of the warehouse's own stock item (no catalog link). */
  async function created(env: ReturnType<typeof setup>, qty = 6) {
    return env.service.create(
      'wh',
      {
        fromBusinessId: 'wh',
        toBusinessId: 'st',
        lines: [{ inventoryItemId: 'w-kurta-m', qty }],
        idempotencyKey: 'k-c',
      },
      manager(),
    );
  }
  const itemsAt = async (env: ReturnType<typeof setup>, biz: string) =>
    (await env.client.inventoryItem.findMany({ where: { businessId: biz } }))
      .length as number;

  describe('readiness at create and dispatch', () => {
    it('create warns about a line the destination has no stock item for', async () => {
      const env = setup({ destRecipe: false });
      const { transfer, unplaceable } = await created(env);
      expect(unplaceable).toEqual([
        {
          lineId: transfer.lines[0].id,
          name: transfer.lines[0].name,
          sku: 'w-kurta-m',
          reason: 'missing',
        },
      ]);
    });

    it('create has no warning when the variant is linked there', async () => {
      const env = setup();
      const { transfer } = await created(env);
      env.lines[0].catalogItemId = 'kurta';
      env.lines[0].variantId = 'v-m';
      const again = await env.service.dispatch(
        'wh',
        transfer.id,
        { idempotencyKey: 'd' },
        manager(),
      );
      expect(again.transfer.status).toBe('in_transit');
    });

    it('dispatch refuses 422 TRANSFER_DEST_UNPLACEABLE naming the line, and moves nothing', async () => {
      const env = setup({ destRecipe: false });
      const { transfer } = await created(env);
      await expect(
        env.service.dispatch(
          'wh',
          transfer.id,
          { idempotencyKey: 'd' },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_DEST_UNPLACEABLE',
          details: {
            outlet: 'ST',
            canCreate: true,
            lines: [
              {
                lineId: transfer.lines[0].id,
                sku: 'w-kurta-m',
                reason: 'missing',
              },
            ],
          },
        },
      });
      expect(
        (await env.ledger()).filter((r: any) => r.kind === 'transfer_out'),
      ).toHaveLength(0);
      expect(env.transfers[0].status).toBe('approved');
    });

    it('the sender confirms createAtDestination: dispatched and audited', async () => {
      const env = setup({ destRecipe: false });
      const { transfer } = await created(env);
      const r = await env.service.dispatch(
        'wh',
        transfer.id,
        { idempotencyKey: 'd', createAtDestination: true },
        manager(),
      );
      expect(r.transfer.status).toBe('in_transit');
      const audit = env.audits.find(
        (a) => a.action === 'inventory.transfer_dispatched',
      );
      expect(audit.details.createAtDestination).toEqual([transfer.lines[0].id]);
    });

    it('another unit at the destination is refused even when confirmed', async () => {
      const env = setup({ destUnit: 'g' });
      const { transfer } = await created(env);
      env.lines[0].catalogItemId = 'kurta';
      env.lines[0].variantId = 'v-m';
      await expect(
        env.service.dispatch(
          'wh',
          transfer.id,
          { idempotencyKey: 'd', createAtDestination: true },
          manager(),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_DEST_UNPLACEABLE',
          details: { canCreate: false, lines: [{ reason: 'unit_mismatch' }] },
        },
      });
    });
  });

  describe('receive with createMissing', () => {
    async function inTransit(env: ReturnType<typeof setup>) {
      const { transfer } = await created(env);
      await env.service.dispatch(
        'wh',
        transfer.id,
        { idempotencyKey: 'd', createAtDestination: true },
        manager(),
      );
      return transfer;
    }

    it('without it the receiver is told it can create the item here', async () => {
      const env = setup({ destRecipe: false });
      const t = await inTransit(env);
      await expect(
        env.service.receive(
          'st',
          t.id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: t.lines[0].id, qtyReceived: 6 }],
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_LINE_NO_STOCK_LINK',
          details: { canCreate: true, sku: 'w-kurta-m' },
        },
      });
    });

    it('creates exactly one stock item at the receiver, stock and cost arrive, and a retry creates nothing more', async () => {
      const env = setup({ destRecipe: false });
      const t = await inTransit(env);
      const whBefore = await itemsAt(env, 'wh');
      const stBefore = await itemsAt(env, 'st');
      const body = {
        idempotencyKey: 'r',
        lines: [{ lineId: t.lines[0].id, qtyReceived: 6 }],
        createMissing: true,
      };
      const { transfer } = await env.service.receive(
        'st',
        t.id,
        body,
        manager('u-store'),
      );
      expect(transfer.status).toBe('received');
      expect(await itemsAt(env, 'st')).toBe(stBefore + 1);
      // Tenant isolation: the sender's rows are untouched.
      expect(await itemsAt(env, 'wh')).toBe(whBefore);
      const createCalls = (env.client.inventoryItem.createMany as jest.Mock)
        .mock.calls;
      expect(createCalls).toHaveLength(1);
      expect(
        createCalls[0][0].data.every((d: any) => d.businessId === 'st'),
      ).toBe(true);
      const made = await env.item(transfer.lines[0].toItemId!, 'st');
      expect(made).toMatchObject({
        businessId: 'st',
        sku: 'w-kurta-m',
        baseUnit: 'pc',
        kind: 'retail',
        trackStock: true,
        isActive: true,
      });
      expect(made.stockBase.toFixed(3)).toBe('6.000');
      expect(made.avgCostBase.toFixed(6)).toBe('400.000000');
      const audit = env.audits.find(
        (a) => a.action === 'inventory.transfer_received',
      );
      expect(audit.details.createdItems).toEqual([
        {
          lineId: t.lines[0].id,
          inventoryItemId: made.id,
          sku: 'w-kurta-m',
        },
      ]);

      // Same key again: a replay, no second item.
      const replay = await env.service.receive(
        'st',
        t.id,
        body,
        manager('u-store'),
      );
      expect(replay.idempotentReplay).toBe(true);
      expect(await itemsAt(env, 'st')).toBe(stBefore + 1);
      expect(createCalls).toHaveLength(1);
    });

    it('a later receive lands on the created item instead of creating another', async () => {
      const env = setup({ destRecipe: false });
      const t = await inTransit(env);
      const stBefore = await itemsAt(env, 'st');
      const lineId = t.lines[0].id;
      await env.service.receive(
        'st',
        t.id,
        {
          idempotencyKey: 'r1',
          lines: [{ lineId, qtyReceived: 2 }],
          createMissing: true,
        },
        manager('u-store'),
      );
      const { transfer } = await env.service.receive(
        'st',
        t.id,
        {
          idempotencyKey: 'r2',
          lines: [{ lineId, qtyReceived: 4 }],
          createMissing: true,
        },
        manager('u-store'),
      );
      expect(await itemsAt(env, 'st')).toBe(stBefore + 1);
      const made = await env.item(transfer.lines[0].toItemId!, 'st');
      expect(made.stockBase.toFixed(3)).toBe('6.000');
    });

    it('never re-creates a SKU an archived stock item holds', async () => {
      const env = setup({ destRecipe: false });
      const t = await inTransit(env);
      // An archived store item already carries the SKU.
      env.fake.setItem('s-kurta-m', {
        isActive: false,
        sku: 'W-KURTA-M',
      } as never);
      await expect(
        env.service.receive(
          'st',
          t.id,
          {
            idempotencyKey: 'r',
            lines: [{ lineId: t.lines[0].id, qtyReceived: 6 }],
            createMissing: true,
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_LINE_NO_STOCK_LINK',
          details: { canCreate: false },
        },
      });
      expect(env.client.inventoryItem.createMany).not.toHaveBeenCalled();
    });
  });

  describe('damaged value per receipt', () => {
    it('values damage at the receipt, and close keeps the same value', async () => {
      const env = setup();
      const id = await dispatched(env, 6);
      const lineId = env.lines[0].id;
      const first = await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r1',
          lines: [{ lineId, qtyReceived: 2, qtyDamaged: 1 }],
        },
        manager('u-store'),
      );
      expect(first.transfer.status).toBe('partially_received');
      expect(first.transfer.valueDamaged).toBe('400.00');
      expect(first.transfer.lines[0].valueDamaged).toBe('400.00');
      const closed = await env.service.receive(
        'st',
        id,
        {
          idempotencyKey: 'r2',
          lines: [{ lineId, qtyReceived: 2 }],
          close: true,
        },
        manager('u-store'),
      );
      expect(closed.transfer).toMatchObject({
        status: 'received',
        valueDamaged: '400.00',
        valueShort: '400.00',
      });
      expect(closed.transfer.lines[0].valueDamaged).toBe('400.00');
    });
  });

  describe('on hand while approving', () => {
    it('shows the source its on hand per line until dispatch, never the destination', async () => {
      const env = setup();
      const { transfer } = await env.service.create(
        'st',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ inventoryItemId: 'w-kurta-m', qty: 4 }],
          idempotencyKey: 'ask',
        },
        manager('u-store'),
      );
      expect(transfer.lines[0].onHand).toBeNull();
      const atSource = await env.service.get('wh', transfer.id, 'manager');
      expect(atSource.lines[0].onHand).toBe('10.000');
    });
  });

  describe('asking for stock the sender keeps under its own catalog', () => {
    const local = {
      items: [
        {
          id: 'local-kurta',
          name: 'Cotton kurta',
          variantAxes: [{ key: 'size', label: 'Size' }],
          variants: [
            { id: 'lv-m', values: { size: 'M' }, sku: 'W-KURTA-M' },
            { id: 'lv-x', values: { size: 'XL' }, sku: 'NOPE-XL' },
          ],
        },
      ],
    };

    it('falls back to the sender’s stock item with the asker’s SKU', async () => {
      const env = setup();
      catalog.readPricingMenu
        .mockResolvedValueOnce(local) // the asker's own catalog
        .mockResolvedValueOnce({ items: [] }); // the sender doesn't carry it
      const { transfer } = await env.service.create(
        'st',
        {
          fromBusinessId: 'wh',
          toBusinessId: 'st',
          lines: [{ catalogItemId: 'local-kurta', variantId: 'lv-m', qty: 2 }],
          idempotencyKey: 'ask',
        },
        manager('u-store'),
      );
      expect(catalog.readPricingMenu.mock.calls[0][1]).toBe('st');
      expect(env.lines[0]).toMatchObject({
        fromItemId: 'w-kurta-m',
        catalogItemId: 'local-kurta',
        variantId: 'lv-m',
      });
      expect(transfer.lines[0].name).toContain('Cotton kurta');
      expect(transfer.status).toBe('requested');
    });

    it('422 TRANSFER_SOURCE_NO_ITEM names the product and the sender', async () => {
      const env = setup();
      catalog.readPricingMenu
        .mockResolvedValueOnce(local)
        .mockResolvedValueOnce({ items: [] });
      await expect(
        env.service.create(
          'st',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'st',
            lines: [
              { catalogItemId: 'local-kurta', variantId: 'lv-x', qty: 1 },
            ],
            idempotencyKey: 'ask',
          },
          manager('u-store'),
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'TRANSFER_SOURCE_NO_ITEM',
          details: {
            outlet: 'WH',
            sku: 'NOPE-XL',
            item: expect.stringContaining('Cotton kurta'),
          },
        },
      });
      expect(env.transfers).toHaveLength(0);
    });
  });

  describe('partners with reasons', () => {
    it('lists blocked outlets of the business with why, never another owner’s franchisee', async () => {
      const env = setup();
      const mh = OUTLETS.find((o) => o.id === 'mh')!;
      const before = mh.settings;
      mh.settings = settings(null);
      featuresOff.add('gj');
      billing.outletCoverage.mockImplementationOnce(
        async (_p: unknown, ids: string[]) =>
          new Map(
            ids.map((i) => [
              i,
              {
                businessId: i,
                state: i === 'st' ? 'uncovered' : 'covered',
                via: 'grant',
                graceUntil: null,
              },
            ]),
          ),
      );
      try {
        const r = await env.service.partnersOf('wh');
        expect(r.partners).toEqual([]);
        const reasons = Object.fromEntries(
          r.blocked.map((b) => [b.id, [b.reason, b.fixHere]]),
        );
        expect(reasons).toEqual({
          mh: ['needs_gstin', false],
          st: ['uncovered', false],
          gj: ['feature_off', false],
        });
        // The franchisee of another owner and another brand stay unnamed.
        expect(r.blocked.map((b) => b.id)).not.toContain('fz');
        expect(r.blocked.map((b) => b.id)).not.toContain('xx');
      } finally {
        mh.settings = before;
      }
    });
  });
});

describe('TransferService (RX-11 inter-GSTIN invoice)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    catalog.readPricingMenu.mockResolvedValue({ items: [] });
  });

  it('MH → GJ: a tax invoice from the transfer-invoice series, IGST at WAC, no challan', async () => {
    const env = setup();
    const id = await invoiced(env, 'gj', 6);
    const t = env.transfers[0];
    expect(t).toMatchObject({
      status: 'in_transit',
      documentKind: 'invoice',
      invoiceNumber: 'WH2627/B000001',
      challanNumber: null,
      gstin: G,
      toGstin: G2,
      supplyType: 'inter',
      placeOfSupply: '24',
      valuation: 'wac',
      valueSent: '2400.00',
      taxableValue: '2400.00',
      cgstAmount: '0.00',
      sgstAmount: '0.00',
      igstAmount: '120.00',
      invoiceTotal: '2520.00',
    });
    // The source's own series (counters per outlet = per GSTIN prefix).
    expect(tax.issueGstNoteNumberInTx).toHaveBeenCalledWith(
      expect.anything(),
      'wh',
      'transfer_invoice',
      expect.any(Date),
    );
    expect(env.lines[0]).toMatchObject({
      hsnCode: '62044200',
      gstRate: '5.00',
      taxableValue: '2400.00',
      igstAmount: '120.00',
    });
    expect(env.outbox).toEqual([
      { businessId: 'wh', docType: 'transfer_invoice', docId: id, version: 1 },
    ]);
    // Stock left the source at its WAC, as for a challan.
    const w = await env.item('w-kurta-m', 'wh');
    expect(w.stockBase.toFixed(3)).toBe('4.000');

    const view = (await env.service.get('wh', id, 'manager')) as any;
    expect(view.documentKind).toBe('invoice');
    expect(view.invoice).toMatchObject({
      number: 'WH2627/B000001',
      supplyType: 'inter',
      sellerGstin: G,
      buyerGstin: G2,
      igst: '120.00',
      total: '2520.00',
      itc: null,
      creditNote: { due: false, number: null },
    });
    // No cost role: the number, never the amounts.
    const staffView = (await env.service.get('wh', id, 'staff')) as any;
    expect(staffView.invoice).toMatchObject({
      number: 'WH2627/B000001',
      total: null,
      igst: null,
    });
    expect(staffView.lines[0].taxableValue).toBeNull();
  });

  it('cost + 10 % when the owner set it (Rule 30)', async () => {
    const env = setup();
    const wh = OUTLETS.find((o) => o.id === 'wh');
    const before = wh.settings;
    wh.settings = {
      ...before,
      inventory: { transferInvoiceValuation: 'cost_plus_10' },
    } as never;
    try {
      await invoiced(env, 'gj', 6);
    } finally {
      wh.settings = before;
    }
    expect(env.transfers[0]).toMatchObject({
      valuation: 'cost_plus_10',
      valueSent: '2400.00',
      taxableValue: '2640.00',
      igstAmount: '132.00',
      invoiceTotal: '2772.00',
    });
  });

  it('two registrations in one state: CGST + SGST, halves rounded per head', async () => {
    const env = setup();
    await invoiced(env, 'mh', 3, { dispatch: { lines: [] } });
    expect(env.transfers[0]).toMatchObject({
      supplyType: 'intra',
      placeOfSupply: '27',
      taxableValue: '1200.00',
      cgstAmount: '30.00',
      sgstAmount: '30.00',
      igstAmount: '0.00',
      invoiceTotal: '1260.00',
    });
  });

  it('refuses a line with no HSN (422) and posts nothing; the dispatch line may carry it, and a rate', async () => {
    const env = setup();
    await expect(
      invoiced(env, 'gj', 2, { taxCode: null }),
    ).rejects.toMatchObject({
      response: { code: 'TRANSFER_INVOICE_LINE_INCOMPLETE' },
    });
    expect(env.outbox).toHaveLength(0);
    expect((await env.item('w-kurta-m', 'wh')).stockBase.toFixed(3)).toBe(
      '10.000',
    );
    expect(env.transfers[0].status).toBe('approved');

    await env.service.dispatch(
      'wh',
      env.transfers[0].id,
      {
        idempotencyKey: 'k-d2',
        lines: [
          { lineId: env.lines[0].id, qty: 2, hsnCode: '6204', gstRate: 12 },
        ],
      },
      manager(),
    );
    expect(env.lines[0]).toMatchObject({
      hsnCode: '6204',
      gstRate: '12.00',
      taxableValue: '800.00',
      igstAmount: '96.00',
    });
  });

  it('one outlet registered, one not → 409 TRANSFER_NEEDS_GSTIN', async () => {
    const env = setup();
    const gj = OUTLETS.find((o) => o.id === 'gj');
    const before = gj.settings;
    gj.settings = settings(null);
    try {
      await expect(
        env.service.create(
          'wh',
          {
            fromBusinessId: 'wh',
            toBusinessId: 'gj',
            lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
            idempotencyKey: 'k',
          },
          manager(),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'TRANSFER_NEEDS_GSTIN' },
      });
    } finally {
      gj.settings = before;
    }
  });

  it('received short: the credit note is valued on close and the destination books ITC net of it', async () => {
    const env = setup();
    const id = await invoiced(env, 'gj', 6);
    const lineId = env.lines[0].id;
    const r = await env.service.receive(
      'gj',
      id,
      {
        idempotencyKey: 'r1',
        lines: [{ lineId, qtyReceived: 4 }],
        close: true,
      },
      manager('u-gj'),
    );
    expect(r.transfer.status).toBe('received');
    expect(env.transfers[0]).toMatchObject({
      creditNoteTaxable: '800.00',
      creditNoteIgst: '40.00',
      creditNoteTotal: '840.00',
      itcIgst: '80.00',
      itcCgst: '0.00',
      itcSgst: '0.00',
    });
    expect(env.transfers[0].itcBookedAt).toBeInstanceOf(Date);
    expect(env.lines[0]).toMatchObject({
      cnTaxable: '800.00',
      cnIgst: '40.00',
    });
    // Stock in at the dispatched cost at the destination.
    const g = await env.item('g-other', 'gj');
    expect(g.stockBase.toFixed(3)).toBe('4.000');
    expect(g.avgCostBase.toFixed(6)).toBe('400.000000');
    expect(env.outbox).toContainEqual({
      businessId: 'gj',
      docType: 'transfer_invoice',
      docId: id,
      version: 1,
    });
    const dest = (await env.service.get('gj', id, 'manager')) as any;
    expect(dest.invoice.itc).toMatchObject({
      igst: '80.00',
      total: '80.00',
    });
    expect(dest.invoice.creditNote).toMatchObject({
      due: true,
      number: null,
      total: '840.00',
    });
  });

  it('received in full: ITC = the invoice tax, no credit note due', async () => {
    const env = setup();
    const id = await invoiced(env, 'gj', 6);
    await env.service.receive(
      'gj',
      id,
      {
        idempotencyKey: 'r1',
        lines: [{ lineId: env.lines[0].id, qtyReceived: 6 }],
      },
      manager('u-gj'),
    );
    expect(env.transfers[0]).toMatchObject({
      status: 'received',
      creditNoteTotal: '0.00',
      itcIgst: '120.00',
    });
    await expect(
      env.service.issueCreditNote(
        'wh',
        id,
        { idempotencyKey: 'cn' },
        manager(),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { details: { status: 'no_credit_due' } },
    });
  });

  it('the source issues the credit note from its credit-note series; replay-safe; never the destination', async () => {
    const env = setup();
    const id = await invoiced(env, 'gj', 6);
    await env.service.receive(
      'gj',
      id,
      {
        idempotencyKey: 'r1',
        lines: [{ lineId: env.lines[0].id, qtyReceived: 5 }],
        close: true,
      },
      manager('u-gj'),
    );
    await expect(
      env.service.issueCreditNote(
        'gj',
        id,
        { idempotencyKey: 'cn' },
        manager(),
      ),
    ).rejects.toMatchObject({ response: { code: 'TRANSFER_WRONG_SIDE' } });

    const first = await env.service.issueCreditNote(
      'wh',
      id,
      { idempotencyKey: 'cn' },
      manager(),
    );
    expect(first.transfer.invoice.creditNote).toMatchObject({
      due: true,
      number: 'WH2627/C000001',
      taxableValue: '400.00',
      igst: '20.00',
      total: '420.00',
    });
    expect(tax.issueGstNoteNumberInTx).toHaveBeenLastCalledWith(
      expect.anything(),
      'wh',
      'credit_note',
      expect.any(Date),
    );
    expect(env.outbox).toContainEqual({
      businessId: 'wh',
      docType: 'transfer_invoice',
      docId: id,
      version: 2,
    });
    const again = await env.service.issueCreditNote(
      'wh',
      id,
      { idempotencyKey: 'cn' },
      manager(),
    );
    expect(again.idempotentReplay).toBe(true);
    await expect(
      env.service.issueCreditNote(
        'wh',
        id,
        { idempotencyKey: 'cn2' },
        manager(),
      ),
    ).rejects.toMatchObject({
      response: { details: { status: 'credit_note_issued' } },
    });
    expect(
      env.audits.filter(
        (a) => a.action === 'inventory.transfer_credit_note_issued',
      ),
    ).toHaveLength(1);
  });

  it('documents: the Rule 46 invoice PDF, no challan, the inward register and the e-way bill source', async () => {
    const env = setup();
    const id = await invoiced(env, 'gj', 6);
    await expect(env.service.challanPdf('wh', id)).rejects.toMatchObject({
      response: { code: 'TRANSFER_WRONG_STATUS' },
    });
    await env.service.taxDocPdf('gj', id, 'invoice');
    const doc = JSON.stringify(
      (env.service as any).pdf.render.mock.calls.at(-1)[0],
    );
    for (const want of [
      'TAX INVOICE',
      'WH2627/B000001',
      G,
      G2,
      'IGST',
      '62044200',
      '2520.00',
    ]) {
      expect(doc).toContain(want);
    }
    await expect(
      env.service.taxDocPdf('wh', id, 'credit_note'),
    ).rejects.toMatchObject({ response: { code: 'TRANSFER_WRONG_STATUS' } });

    await env.service.receive(
      'gj',
      id,
      {
        idempotencyKey: 'r1',
        lines: [{ lineId: env.lines[0].id, qtyReceived: 6 }],
      },
      manager('u-gj'),
    );
    const day = env.transfers[0].invoiceDate.toISOString().slice(0, 10);
    const rows = await env.service.inwardRegister('gj', { from: day, to: day });
    expect(rows).toEqual([
      expect.objectContaining({
        invoiceNumber: 'WH2627/B000001',
        supplierGstin: G,
        igst: '120.00',
        itcIgst: '120.00',
      }),
    ]);
    // The source's register of what it received is empty.
    expect(
      await env.service.inwardRegister('wh', { from: day, to: day }),
    ).toEqual([]);

    const src = await env.service.ewbSourceOf('wh', id);
    expect(src).toMatchObject({
      sourceKind: 'transfer',
      docType: 'INV',
      subSupplyType: 1,
      docNumber: 'WH2627/B000001',
      value: '2520.00',
      interState: true,
    });
    expect(src.lines[0]).toMatchObject({ hsn: '62044200', igst: '120.00' });
  });

  it('credit note routes are managers only; documents for the readers', () => {
    const write = Reflect.getMetadata(
      BUSINESS_ROLES_KEY,
      TransferController.prototype.creditNote,
    ) as string[];
    expect(write).not.toContain('staff');
    expect(write).not.toContain('accountant');
    const read = Reflect.getMetadata(
      BUSINESS_ROLES_KEY,
      TransferController.prototype.invoicePdf,
    ) as string[];
    expect(read).toContain('accountant');
    expect(read).not.toContain('staff');
  });
});

describe('TransferService (RX-11) values stay with cost roles', () => {
  beforeEach(() => jest.clearAllMocks());

  it('refuses the invoice PDF and the inward register to a role that does not see cost', async () => {
    const env = setup();
    const id = await invoiced(env, 'gj', 2);
    await expect(
      env.service.taxDocPdf('gj', id, 'invoice', 'staff'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      env.service.inwardRegister(
        'gj',
        { from: '2026-01-01', to: '2026-12-31' },
        'staff',
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      env.service.taxDocPdf('gj', id, 'invoice', 'accountant'),
    ).resolves.toMatchObject({ filename: expect.stringContaining('B000001') });
  });
});

describe('TransferService (RX-11) money-path review', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    catalog.readPricingMenu.mockResolvedValue({ items: [] });
  });

  it('refuses to invoice an uncosted line (422) and rolls the number and stock back', async () => {
    const env = setup();
    const { transfer } = await env.service.create(
      'wh',
      {
        fromBusinessId: 'wh',
        toBusinessId: 'gj',
        lines: [{ inventoryItemId: 'w-belt', qty: 2 }],
        idempotencyKey: 'k-belt',
      },
      manager(),
    );
    await expect(
      env.service.dispatch(
        'wh',
        transfer.id,
        {
          idempotencyKey: 'k-d',
          lines: [{ lineId: env.lines[0].id, qty: 2, hsnCode: '4203' }],
          createAtDestination: true,
        },
        manager(),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'TRANSFER_INVOICE_LINE_INCOMPLETE',
        details: { reason: 'no_cost' },
      },
    });
    expect(env.transfers[0]).toMatchObject({
      status: 'approved',
      invoiceNumber: null,
    });
    expect(env.outbox).toHaveLength(0);
  });

  it('a dispatch rate never overrides the product’s own rate; one that is used is audited', async () => {
    const env = setup();
    const { transfer } = await env.service.create(
      'wh',
      {
        fromBusinessId: 'wh',
        toBusinessId: 'gj',
        lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
        idempotencyKey: 'k-r',
      },
      manager(),
    );
    env.lines[0].catalogItemId = 'kurta';
    env.lines[0].variantId = 'v-m';
    catalog.readPricingMenu.mockResolvedValue({
      items: [{ ...kurtaItem('33049990'), customTaxRate: 18 }],
    });
    await env.service.dispatch(
      'wh',
      transfer.id,
      {
        idempotencyKey: 'k-d',
        lines: [{ lineId: env.lines[0].id, qty: 1, gstRate: 5 }],
      },
      manager(),
    );
    expect(env.lines[0]).toMatchObject({
      gstRate: '18.00',
      taxableValue: '400.00',
      igstAmount: '72.00',
    });
    const dispatchedAudit = env.audits.find(
      (a) => a.action === 'inventory.transfer_dispatched',
    );
    expect(dispatchedAudit.details.chosenRates).toBeUndefined();
  });

  it('records a dispatch rate that filled a gap in the audit row', async () => {
    const env2 = setup();
    const { transfer } = await env2.service.create(
      'wh',
      {
        fromBusinessId: 'wh',
        toBusinessId: 'gj',
        lines: [{ inventoryItemId: 'w-kurta-m', qty: 1 }],
        idempotencyKey: 'k-r2',
      },
      manager(),
    );
    await env2.service.dispatch(
      'wh',
      transfer.id,
      {
        idempotencyKey: 'k-d2',
        createAtDestination: true,
        lines: [
          { lineId: env2.lines[0].id, qty: 1, hsnCode: '4203', gstRate: 12 },
        ],
      },
      manager(),
    );
    expect(env2.lines[0]).toMatchObject({
      gstRate: '12.00',
      igstAmount: '48.00',
    });
    const a = env2.audits.find(
      (x) => x.action === 'inventory.transfer_dispatched',
    );
    expect(a.details.chosenRates).toEqual([
      { lineId: env2.lines[0].id, rate: 12 },
    ]);
  });
});
