import {
  decideScope,
  makeAllOperationsHandler,
  TENANT_MODELS,
} from './tenant-extension';
import { TenantContext } from './tenant-context';

/**
 * Drive the real `$allOperations` handler with a spy `query`, inside a tenant
 * scope, and report what args were ultimately forwarded to the DB.
 */
const extractScope = (opts: {
  enforce: boolean;
  businessId: string;
  crossTenant?: boolean;
}) => {
  const handle = makeAllOperationsHandler(opts.enforce);
  const runOp = (model: string, operation: string, args: unknown) => {
    let forwardedArgs: unknown;
    const query = (a: unknown) => {
      forwardedArgs = a;
      return Promise.resolve('ok');
    };
    const exec = () =>
      handle({ model, operation, args, query }).then(() => ({ forwardedArgs }));
    return TenantContext.run({ businessId: opts.businessId }, () =>
      opts.crossTenant ? TenantContext.runCrossTenant(exec) : exec(),
    );
  };
  return { runOp };
};

/**
 * Exhaustive tests for the pure tenant-scoping decision. This is the security
 * core of Phase 2.2: given the active tenant, every model operation must either
 * be scoped to that tenant, left alone (non-tenant model / no context), or
 * flagged as a cross-tenant violation. No DB required.
 */
describe('decideScope — tenant query scoping (Bug: cross-tenant leakage)', () => {
  const R = 'r-1';

  describe('no-op cases', () => {
    it('passes through when there is no active tenant', () => {
      expect(decideScope('Order', 'findMany', {}, undefined)).toEqual({
        kind: 'passthrough',
      });
    });

    it('passes through for a non-tenant model', () => {
      expect(decideScope('Business', 'findMany', {}, R)).toEqual({
        kind: 'passthrough',
      });
      expect(decideScope('BusinessUser', 'findFirst', {}, R)).toEqual({
        kind: 'passthrough',
      });
    });

    it('passes through when model is undefined (raw queries)', () => {
      expect(decideScope(undefined, 'findMany', {}, R)).toEqual({
        kind: 'passthrough',
      });
    });
  });

  describe('where-scoped reads', () => {
    it('injects businessId into a findMany with no where', () => {
      expect(decideScope('Order', 'findMany', {}, R)).toEqual({
        kind: 'scoped',
        args: { where: { businessId: R } },
      });
    });

    it('injects businessId alongside an existing filter', () => {
      const d = decideScope(
        'Payment',
        'findMany',
        { where: { status: 'paid' } },
        R,
      );
      expect(d).toEqual({
        kind: 'scoped',
        args: { where: { status: 'paid', businessId: R } },
      });
    });

    it('leaves a matching businessId in place', () => {
      const d = decideScope(
        'Order',
        'findFirst',
        { where: { businessId: R } },
        R,
      );
      expect(d).toEqual({
        kind: 'scoped',
        args: { where: { businessId: R } },
      });
    });

    it('flags a mismatched businessId as a violation', () => {
      const d = decideScope(
        'Order',
        'findMany',
        { where: { businessId: 'r-other' } },
        R,
      );
      expect(d.kind).toBe('violation');
    });

    it('scopes count / aggregate / groupBy / updateMany / deleteMany', () => {
      for (const op of [
        'count',
        'aggregate',
        'groupBy',
        'updateMany',
        'deleteMany',
      ]) {
        const d = decideScope('InventoryItem', op, {}, R);
        expect(d).toEqual({
          kind: 'scoped',
          args: { where: { businessId: R } },
        });
      }
    });
  });

  describe('create paths', () => {
    it('injects businessId into create data', () => {
      const d = decideScope('Order', 'create', { data: { total: 10 } }, R);
      expect(d).toEqual({
        kind: 'scoped',
        args: { data: { total: 10, businessId: R } },
      });
    });

    it('flags a create with a foreign businessId', () => {
      const d = decideScope(
        'Order',
        'create',
        { data: { businessId: 'r-other' } },
        R,
      );
      expect(d.kind).toBe('violation');
    });

    it('injects businessId into every createMany row', () => {
      const d = decideScope(
        'StockTransaction',
        'createMany',
        { data: [{ qty: 1 }, { qty: 2 }] },
        R,
      );
      expect(d).toEqual({
        kind: 'scoped',
        args: {
          data: [
            { qty: 1, businessId: R },
            { qty: 2, businessId: R },
          ],
        },
      });
    });

    it('flags a createMany where any row targets another tenant', () => {
      const d = decideScope(
        'StockTransaction',
        'createMany',
        { data: [{ qty: 1 }, { qty: 2, businessId: 'r-other' }] },
        R,
      );
      expect(d.kind).toBe('violation');
    });
  });

  describe('by-unique-id ops', () => {
    it('passes through a findUnique (unique where cannot take businessId)', () => {
      expect(
        decideScope('Order', 'findUnique', { where: { id: 'o-1' } }, R),
      ).toEqual({ kind: 'passthrough' });
    });

    it('still flags an explicit foreign businessId on update', () => {
      const d = decideScope(
        'Order',
        'update',
        { where: { id: 'o-1', businessId: 'r-other' }, data: {} },
        R,
      );
      expect(d.kind).toBe('violation');
    });
  });
});

/**
 * The extension wrapper: shadow mode observes but never changes behaviour;
 * enforce mode applies the scoped args and blocks violations.
 */
describe('createTenantExtension — shadow vs enforce', () => {
  const R = 'r-1';

  it('shadow mode injects nothing and never throws on violation', async () => {
    const { runOp } = extractScope({ enforce: false, businessId: R });

    // scoped decision → original args still forwarded unchanged
    const scoped = await runOp('Order', 'findMany', { where: { status: 'x' } });
    expect(scoped.forwardedArgs).toEqual({ where: { status: 'x' } });

    // violation → logged, original args forwarded, no throw
    const viol = await runOp('Order', 'findMany', {
      where: { businessId: 'r-other' },
    });
    expect(viol.forwardedArgs).toEqual({ where: { businessId: 'r-other' } });
  });

  it('enforce mode applies scoped args', async () => {
    const { runOp } = extractScope({ enforce: true, businessId: R });
    const res = await runOp('Order', 'findMany', { where: { status: 'x' } });
    expect(res.forwardedArgs).toEqual({
      where: { status: 'x', businessId: R },
    });
  });

  it('enforce mode blocks a cross-tenant query', async () => {
    const { runOp } = extractScope({ enforce: true, businessId: R });
    await expect(
      runOp('Order', 'findMany', { where: { businessId: 'r-other' } }),
    ).rejects.toThrow(/Cross-tenant/);
  });

  it('never scopes inside a cross-tenant escape hatch', async () => {
    const { runOp } = extractScope({
      enforce: true,
      businessId: R,
      crossTenant: true,
    });
    const res = await runOp('Order', 'findMany', {});
    expect(res.forwardedArgs).toEqual({}); // untouched
  });
});

/**
 * FND-1: the Prisma field is `businessId` now (column `business_id` since
 * FND-1b). The extension compares and injects by string key, so a missed key
 * would silently turn the defence in depth off; these pin the new key end to
 * end through the real handler.
 */
describe('tenant extension keys on businessId (FND-1)', () => {
  const R = 'biz-1';
  const LEGACY = 'restaurant' + 'Id';

  it('refuses a query whose businessId names another business', async () => {
    const { runOp } = extractScope({ enforce: true, businessId: R });
    await expect(
      runOp('Customer', 'findFirst', { where: { businessId: 'biz-2' } }),
    ).rejects.toThrow(/Cross-tenant/);
    await expect(
      runOp('Payment', 'create', { data: { businessId: 'biz-2' } }),
    ).rejects.toThrow(/Cross-tenant/);
    await expect(
      runOp('Order', 'update', {
        where: { id: 'o-1', businessId: 'biz-2' },
        data: {},
      }),
    ).rejects.toThrow(/Cross-tenant/);
  });

  it('injects a missing businessId, and never the old key', async () => {
    const { runOp } = extractScope({ enforce: true, businessId: R });
    const read = await runOp('Order', 'findMany', { where: { status: 'x' } });
    expect(read.forwardedArgs).toEqual({
      where: { status: 'x', businessId: R },
    });
    const made = await runOp('Table', 'createMany', {
      data: [{ tableNumber: '1' }, { tableNumber: '2' }],
    });
    expect(made.forwardedArgs).toEqual({
      data: [
        { tableNumber: '1', businessId: R },
        { tableNumber: '2', businessId: R },
      ],
    });
    const created = await runOp('Expense', 'create', { data: { amount: 1 } });
    expect(created.forwardedArgs).toEqual({
      data: { amount: 1, businessId: R },
    });
    for (const r of [read, made, created]) {
      expect(JSON.stringify(r.forwardedArgs)).not.toContain(LEGACY);
    }
  });

  it('a stray old-name key is not taken as the tenant key', () => {
    // An unrenamed caller can't pass a foreign business under the old name and
    // skip the check: the context's businessId is still injected beside it
    // (Prisma then rejects the unknown field).
    expect(
      decideScope('Order', 'findMany', { where: { [LEGACY]: 'biz-2' } }, R),
    ).toEqual({
      kind: 'scoped',
      args: { where: { [LEGACY]: 'biz-2', businessId: R } },
    });
  });
});

/**
 * CAT-1 (foundations plan §3.4): the relational catalog splits in two.
 * Outlet-owned rows (they carry business_id) are tenant models and get the
 * usual scoping; rows keyed only by catalog_id are NOT, because a brand
 * catalog is shared by its member businesses and injecting businessId would
 * hide it (they go through CatalogScope instead).
 */
describe('relational catalog models (CAT-1)', () => {
  const R = 'biz-1';
  const OUTLET_OWNED = [
    // RX-16: import runs and saved mappings.
    'ImportRun',
    'ImportMappingTemplate',
    'ImportImageTask',
    // RX-50: imported GSTR-2B statements and their documents.
    'Gstr2bImport',
    'Gstr2bRow',
    // RX-45: opening balances and month closes.
    'LedgerOpening',
    'CustomerOpeningBalance',
    'LedgerPeriodClose',
    'CatalogItemServiceStaff',
    'CatalogItemServiceResource',
    'CatalogPosTab',
    'CatalogOutletOverride',
    'CatalogBackfillLeftover',
  ];
  const CATALOG_KEYED = [
    'Catalog',
    'CatalogCategory',
    'CatalogItem',
    'CatalogItemFood',
    'CatalogItemService',
    'CatalogComboComponent',
    'CatalogOptionGroup',
    'CatalogOption',
    'CatalogItemOptionGroup',
    'CatalogGroup',
    'CatalogGroupItem',
    'CatalogCode',
    // RX-21: brand schemes are shared by the brand's outlets (read through
    // src/lib/promotions, which names the business explicitly).
    'Promotion',
  ];

  it.each(OUTLET_OWNED)('%s is a tenant model', (model) => {
    expect(TENANT_MODELS.has(model)).toBe(true);
    expect(decideScope(model, 'findMany', { where: {} }, R)).toEqual({
      kind: 'scoped',
      args: { where: { businessId: R } },
    });
    expect(decideScope(model, 'create', { data: {} }, R)).toEqual({
      kind: 'scoped',
      args: { data: { businessId: R } },
    });
  });

  it.each(OUTLET_OWNED)('%s refuses another business', (model) => {
    expect(
      decideScope(model, 'updateMany', { where: { businessId: 'biz-2' } }, R)
        .kind,
    ).toBe('violation');
    expect(
      decideScope(model, 'createMany', { data: [{ businessId: 'biz-2' }] }, R)
        .kind,
    ).toBe('violation');
  });

  it.each(CATALOG_KEYED)(
    '%s is not a tenant model (brand rows must stay visible)',
    (model) => {
      expect(TENANT_MODELS.has(model)).toBe(false);
      expect(
        decideScope(model, 'findMany', { where: { catalogId: 'c-1' } }, R),
      ).toEqual({ kind: 'passthrough' });
    },
  );

  it('blocks an override write for another business under enforcement', async () => {
    const { runOp } = extractScope({ enforce: true, businessId: R });
    await expect(
      runOp('CatalogOutletOverride', 'deleteMany', {
        where: { businessId: 'biz-2' },
      }),
    ).rejects.toThrow(/Cross-tenant/);
    const ok = await runOp('CatalogPosTab', 'findMany', {});
    expect(ok.forwardedArgs).toEqual({ where: { businessId: R } });
  });
});
