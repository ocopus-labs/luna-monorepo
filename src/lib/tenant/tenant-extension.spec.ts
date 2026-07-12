import { decideScope, makeAllOperationsHandler } from './tenant-extension';
import { TenantContext } from './tenant-context';

/**
 * Drive the real `$allOperations` handler with a spy `query`, inside a tenant
 * scope, and report what args were ultimately forwarded to the DB.
 */
const extractScope = (opts: {
  enforce: boolean;
  restaurantId: string;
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
    return TenantContext.run({ restaurantId: opts.restaurantId }, () =>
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
      expect(decideScope('Restaurant', 'findMany', {}, R)).toEqual({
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
    it('injects restaurantId into a findMany with no where', () => {
      expect(decideScope('Order', 'findMany', {}, R)).toEqual({
        kind: 'scoped',
        args: { where: { restaurantId: R } },
      });
    });

    it('injects restaurantId alongside an existing filter', () => {
      const d = decideScope(
        'Payment',
        'findMany',
        { where: { status: 'paid' } },
        R,
      );
      expect(d).toEqual({
        kind: 'scoped',
        args: { where: { status: 'paid', restaurantId: R } },
      });
    });

    it('leaves a matching restaurantId in place', () => {
      const d = decideScope(
        'Order',
        'findFirst',
        { where: { restaurantId: R } },
        R,
      );
      expect(d).toEqual({
        kind: 'scoped',
        args: { where: { restaurantId: R } },
      });
    });

    it('flags a mismatched restaurantId as a violation', () => {
      const d = decideScope(
        'Order',
        'findMany',
        { where: { restaurantId: 'r-other' } },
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
          args: { where: { restaurantId: R } },
        });
      }
    });
  });

  describe('create paths', () => {
    it('injects restaurantId into create data', () => {
      const d = decideScope('Order', 'create', { data: { total: 10 } }, R);
      expect(d).toEqual({
        kind: 'scoped',
        args: { data: { total: 10, restaurantId: R } },
      });
    });

    it('flags a create with a foreign restaurantId', () => {
      const d = decideScope(
        'Order',
        'create',
        { data: { restaurantId: 'r-other' } },
        R,
      );
      expect(d.kind).toBe('violation');
    });

    it('injects restaurantId into every createMany row', () => {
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
            { qty: 1, restaurantId: R },
            { qty: 2, restaurantId: R },
          ],
        },
      });
    });

    it('flags a createMany where any row targets another tenant', () => {
      const d = decideScope(
        'StockTransaction',
        'createMany',
        { data: [{ qty: 1 }, { qty: 2, restaurantId: 'r-other' }] },
        R,
      );
      expect(d.kind).toBe('violation');
    });
  });

  describe('by-unique-id ops', () => {
    it('passes through a findUnique (unique where cannot take restaurantId)', () => {
      expect(
        decideScope('Order', 'findUnique', { where: { id: 'o-1' } }, R),
      ).toEqual({ kind: 'passthrough' });
    });

    it('still flags an explicit foreign restaurantId on update', () => {
      const d = decideScope(
        'Order',
        'update',
        { where: { id: 'o-1', restaurantId: 'r-other' }, data: {} },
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
    const { runOp } = extractScope({ enforce: false, restaurantId: R });

    // scoped decision → original args still forwarded unchanged
    const scoped = await runOp('Order', 'findMany', { where: { status: 'x' } });
    expect(scoped.forwardedArgs).toEqual({ where: { status: 'x' } });

    // violation → logged, original args forwarded, no throw
    const viol = await runOp('Order', 'findMany', {
      where: { restaurantId: 'r-other' },
    });
    expect(viol.forwardedArgs).toEqual({ where: { restaurantId: 'r-other' } });
  });

  it('enforce mode applies scoped args', async () => {
    const { runOp } = extractScope({ enforce: true, restaurantId: R });
    const res = await runOp('Order', 'findMany', { where: { status: 'x' } });
    expect(res.forwardedArgs).toEqual({
      where: { status: 'x', restaurantId: R },
    });
  });

  it('enforce mode blocks a cross-tenant query', async () => {
    const { runOp } = extractScope({ enforce: true, restaurantId: R });
    await expect(
      runOp('Order', 'findMany', { where: { restaurantId: 'r-other' } }),
    ).rejects.toThrow(/Cross-tenant/);
  });

  it('never scopes inside a cross-tenant escape hatch', async () => {
    const { runOp } = extractScope({
      enforce: true,
      restaurantId: R,
      crossTenant: true,
    });
    const res = await runOp('Order', 'findMany', {});
    expect(res.forwardedArgs).toEqual({}); // untouched
  });
});
