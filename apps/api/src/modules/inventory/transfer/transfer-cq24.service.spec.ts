/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- hand-built prisma fake */
import {
  billing,
  catalog,
  settings,
  G,
  OUTLETS,
  manager,
  setup,
  dispatched,
} from './transfer.service.fixture';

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
  return { ...actual, outletCoverage: jest.fn() };
});

describe('TransferService (CQ-24) transfers never strand goods', () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
      const made = await env.item(transfer.lines[0].toItemId, 'st');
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
      const made = await env.item(transfer.lines[0].toItemId, 'st');
      expect(made.stockBase.toFixed(3)).toBe('6.000');
    });

    it('never re-creates a SKU an archived stock item holds', async () => {
      const env = setup({ destRecipe: false });
      const t = await inTransit(env);
      // An archived store item already carries the SKU.
      env.fake.setItem('s-kurta-m', {
        isActive: false,
        sku: 'W-KURTA-M',
      });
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
      const mh = OUTLETS.find((o) => o.id === 'mh');
      const before = mh.settings;
      mh.settings = settings(null);
      const gj = OUTLETS.find((o) => o.id === 'gj');
      gj.enabledFeatures = ['inventory'];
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
        gj.enabledFeatures = ['inventory', 'stock-transfers'];
      }
    });
  });
});

describe('TransferService (CQ-24) a blocked partner is refused at create and dispatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    catalog.readPricingMenu.mockResolvedValue({ items: [] });
  });

  const st = () => OUTLETS.find((o) => o.id === 'st');
  const coverStore = (state: string) =>
    billing.outletCoverage.mockImplementation(
      async (_p: unknown, ids: string[]) =>
        new Map(
          ids.map((i) => [
            i,
            {
              businessId: i,
              state: i === 'st' ? state : 'covered',
              via: 'grant',
              graceUntil: null,
            },
          ]),
        ),
    );
  /** Each `partnersOf` reason: how to break the store, how to fix it, the refusal. */
  const CASES: Array<
    [string, () => void, () => void, Record<string, unknown>]
  > = [
    [
      'needs_gstin',
      () => (st().settings = settings(null)),
      () => (st().settings = settings(G)),
      { code: 'TRANSFER_NEEDS_GSTIN', details: { reason: 'needs_gstin' } },
    ],
    [
      'needs_sale',
      () => (st().franchiseRelation = 'franchisee'),
      () => (st().franchiseRelation = 'company'),
      { code: 'TRANSFER_NEEDS_SALE', details: { reason: 'needs_sale' } },
    ],
    [
      'inactive',
      () => (st().status = 'suspended'),
      () => (st().status = 'active'),
      { code: 'TRANSFER_PARTNER_INACTIVE', details: { reason: 'inactive' } },
    ],
    [
      'uncovered',
      () => coverStore('uncovered'),
      () => coverStore('covered'),
      { code: 'FEATURE_NOT_IN_PLAN' },
    ],
    [
      'feature_off',
      () => (st().enabledFeatures = ['inventory']),
      () => (st().enabledFeatures = ['inventory', 'stock-transfers']),
      {
        code: 'TRANSFER_PARTNER_BLOCKED',
        details: { outlet: 'ST', reason: 'feature_off' },
      },
    ],
  ];
  const body = (key: string) => ({
    fromBusinessId: 'wh',
    toBusinessId: 'st',
    lines: [{ inventoryItemId: 'w-kurta-m', qty: 2 }],
    idempotencyKey: key,
  });

  it.each(CASES)(
    '%s: partnersOf blocks it, create and dispatch refuse it, both go once fixed',
    async (reason, breakIt, fixIt, refusal) => {
      const env = setup();
      const { transfer } = await env.service.create(
        'wh',
        body('k0'),
        manager(),
      );
      breakIt();
      try {
        const listed = await env.service.partnersOf('wh');
        expect(listed.blocked.find((b) => b.id === 'st')?.reason).toBe(reason);
        await expect(
          env.service.create('wh', body('k1'), manager()),
        ).rejects.toMatchObject({ response: refusal });
        await expect(
          env.service.dispatch(
            'wh',
            transfer.id,
            { idempotencyKey: 'd', createAtDestination: true },
            manager(),
          ),
        ).rejects.toMatchObject({ response: refusal });
        expect(
          (await env.ledger()).filter((r: any) => r.kind === 'transfer_out'),
        ).toHaveLength(0);
      } finally {
        fixIt();
      }
      await env.service.create('wh', body('k2'), manager());
      const sent = await env.service.dispatch(
        'wh',
        transfer.id,
        { idempotencyKey: 'd2', createAtDestination: true },
        manager(),
      );
      expect(sent.transfer.status).toBe('in_transit');
    },
  );
});
