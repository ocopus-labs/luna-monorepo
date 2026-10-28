/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/franchise', () =>
  jest
    .requireActual('../../../test/helpers/franchise-scope-mock')
    .franchiseModuleMock(),
);

import { isCiphertextEnvelope } from 'src/lib/crypto';
import { openSupplierBank } from './supplier.service';
import {
  BANK,
  brandRow,
  hqScope,
  lastFranchiseAudit,
  linkedSupplier,
  optsOf,
  outcomes,
  outlet,
  ownSupplier,
  recordFranchiseAudit,
  setup,
  useEncryptionKey,
  type Env,
  type Outlet,
} from '../../../test/helpers/fake-brand-supplier-env';

/**
 * RX-51 brand supplier master: edits, unlink and delete. Edits bump the
 * version and reach only linked outlets (never create or adopt); unlink
 * touches one outlet in its own scope; delete is the owner's, scoped by
 * franchise. Audits name fields, never values. The fake is
 * `test/helpers/fake-brand-supplier-env.ts`.
 */

const linkedSetup = () =>
  setup({
    outlets: [outlet('o1'), outlet('o2'), outlet('o3')],
    suppliers: [
      linkedSupplier('s-o1', 'o1', 2, {
        code: 'DD',
        status: 'active',
        notes: 'O1 note',
      }),
      // o2 has an unlinked supplier of the same name: an edit must not adopt it.
      ownSupplier('s-o2', 'Dairy Direct', { businessId: 'o2' }),
      linkedSupplier('s-o3', 'o3', 2, { code: 'DD', status: 'inactive' }),
    ],
  });

const unlinkO1 = (env: Env) =>
  env.service.unlink('f1', 'bs-1', 'o1', 'u-owner');

const unlinkAudited = () =>
  recordFranchiseAudit.mock.calls.some(
    (c) => (c[1] as any).action === 'franchise.supplier_unlinked',
  );

const withDelete = (env: Env) => {
  env.prisma.brandSupplier.deleteMany = jest.fn(async ({ where }: any) => {
    const i = env.brand.findIndex(
      (b) => b.id === where.id && b.franchiseId === where.franchiseId,
    );
    if (i >= 0) env.brand.splice(i, 1);
    return { count: i >= 0 ? 1 : 0 };
  });
  return env;
};

const removeBs1 = (env: Env) => env.service.remove('f1', 'bs-1', 'u-owner');

describe('BrandSupplierService (RX-51)', () => {
  useEncryptionKey();

  describe('update', () => {
    it('bumps the version and copies to linked outlets only (never creates or adopts)', async () => {
      const env = linkedSetup();
      const { supplier, results } = await env.service.update(
        'f1',
        'bs-1',
        { name: 'Dairy Direct Foods', creditDays: 30 },
        'u-owner',
      );
      expect(supplier.version).toBe(3);
      expect(results.map((r) => [r.businessId, r.status])).toEqual([
        ['o1', 'synced'],
        ['o3', 'synced'],
      ]);
      expect(env.at('o1')[0]).toMatchObject({
        name: 'Dairy Direct Foods',
        nameKey: 'dairy direct foods',
        creditDays: 30,
        brandVersion: 3,
        notes: 'O1 note',
      });
      expect(env.at('o2')[0]).toMatchObject({
        name: 'Dairy Direct',
        brandSupplierId: null,
      });
      expect(env.prisma.supplier.create).not.toHaveBeenCalled();
      // The linked read was the cross-tenant one, over the scope's ids.
      expect(env.crossReads[0]).toMatchObject({
        cross: true,
        where: {
          businessId: { in: ['o1', 'o2', 'o3'] },
          brandSupplierId: 'bs-1',
        },
      });
      // Outlet writes ran in each outlet's own scope.
      expect(env.txScopes.slice(1)).toEqual([
        { businessId: 'o1', cross: false },
        { businessId: 'o3', cross: false },
      ]);
    });

    it('status reaches the outlets only when it changed', async () => {
      const env = linkedSetup();
      await env.service.update(
        'f1',
        'bs-1',
        { notes: 'new HQ note', status: 'active' },
        'u-owner',
      );
      // Status sent but unchanged: o3 keeps its own "inactive".
      expect(env.at('o3')[0].status).toBe('inactive');
      expect(env.at('o3')[0].brandVersion).toBe(3);
      await env.service.update('f1', 'bs-1', { status: 'inactive' }, 'u-owner');
      expect(env.at('o1')[0].status).toBe('inactive');
      expect(env.at('o3')[0].status).toBe('inactive');
    });

    it('a copy that clashes at one outlet leaves it out of date; the others still sync', async () => {
      const env = linkedSetup();
      env.suppliers.push({
        id: 's-o3b',
        businessId: 'o3',
        name: 'Other',
        nameKey: 'other',
        code: 'NEW',
        brandSupplierId: null,
        status: 'active',
      });
      const { results, supplier } = await env.service.update(
        'f1',
        'bs-1',
        { code: 'NEW' },
        'u-owner',
      );
      expect(outcomes(results)).toEqual([
        ['o1', 'synced', null],
        ['o3', 'skipped', 'code_taken'],
      ]);
      expect(env.at('o3').find((s) => s.id === 's-o3').brandVersion).toBe(2);
      expect(supplier.links.find((l) => l.businessId === 'o3').state).toBe(
        'out_of_date',
      );
      expect(supplier.links.find((l) => l.businessId === 'o1').state).toBe(
        'in_sync',
      );
    });

    it('audits field names (bank as one "bank"), never values', async () => {
      const env = linkedSetup();
      await env.service.update(
        'f1',
        'bs-1',
        {
          phone: '+919000000001',
          bank: { ...BANK, accountNumber: '999988887777' },
        },
        'u-owner',
      );
      const row = recordFranchiseAudit.mock.calls.find(
        (c) => (c[1] as any).action === 'franchise.supplier_updated',
      )[1] as any;
      expect(row).toMatchObject({
        targetType: 'brand_supplier',
        targetId: 'bs-1',
      });
      expect(row.details.fields.sort()).toEqual(['bank', 'phone']);
      const text = JSON.stringify(row.details);
      expect(text).not.toContain('9000000001');
      expect(text).not.toContain('999988887777');
      // The new envelope reached the linked outlets sealed.
      expect(isCiphertextEnvelope(env.at('o1')[0].bankDetails)).toBe(true);
      expect(openSupplierBank(env.at('o1')[0].bankDetails).accountNumber).toBe(
        '999988887777',
      );
    });
  });

  describe('unlink', () => {
    it('nulls the link at that outlet only, in its scope; its supplier stays', async () => {
      const env = setup({
        outlets: [outlet('o1'), outlet('o2')],
        suppliers: [linkedSupplier('s-o1', 'o1'), linkedSupplier('s-o2', 'o2')],
      });
      const r = await unlinkO1(env);
      expect(r).toMatchObject({
        businessId: 'o1',
        status: 'unlinked',
        supplierId: 's-o1',
      });
      expect(env.prisma.supplier.updateMany).toHaveBeenCalledWith({
        where: { id: 's-o1', businessId: 'o1' },
        data: { brandSupplierId: null, brandVersion: null },
      });
      expect(env.at('o1')[0]).toMatchObject({
        id: 's-o1',
        name: 'Dairy Direct',
        brandSupplierId: null,
      });
      expect(env.at('o2')[0]).toMatchObject({
        brandSupplierId: 'bs-1',
        brandVersion: 2,
      });
      expect(env.txScopes).toEqual([{ businessId: 'o1', cross: false }]);
      expect((hqScope.mock.calls.at(-1)[3] as any).businessIds).toEqual(['o1']);
      expect(lastFranchiseAudit()).toMatchObject({
        action: 'franchise.supplier_unlinked',
        targetType: 'brand_supplier',
        businessId: 'o1',
        details: {},
      });
    });

    it('an outlet outside the scope, or not linked, is a 404', async () => {
      const env = setup({ outlets: [outlet('o1')] });
      await expect(
        env.service.unlink('f1', 'bs-1', 'not-mine', 'u-owner'),
      ).rejects.toMatchObject({ status: 404 });
      await expect(unlinkO1(env)).rejects.toMatchObject({ status: 404 });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<Outlet>, string]>([
      [
        'a console-only franchisee',
        { relation: 'franchisee', hqAccess: 'console' },
        'console_access',
      ],
      ['a paused outlet', { status: 'paused' }, 'inactive'],
      ['an outlet in grace', { coverage: 'grace' }, 'not_covered'],
    ])(
      'at %s HQ writes nothing: skipped with a reason',
      async (_why, over, reason) => {
        const env = setup({
          // o2 keeps the write gate open (covered + active).
          outlets: [outlet('o1', over), outlet('o2')],
          suppliers: [linkedSupplier('s-o1', 'o1')],
        });
        const r = await unlinkO1(env);
        expect(r).toEqual({
          businessId: 'o1',
          name: 'Outlet o1',
          status: 'skipped',
          reason,
          supplierId: null,
        });
        expect(env.prisma.$transaction).not.toHaveBeenCalled();
        expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
        expect(env.at('o1')[0].brandSupplierId).toBe('bs-1');
        expect(unlinkAudited()).toBe(false);
      },
    );
  });

  describe('remove', () => {
    it('the owner deletes it, scoped by franchise; audited with empty details in the transaction', async () => {
      const env = withDelete(setup());
      await removeBs1(env);
      expect(optsOf(0)).toMatchObject({
        roles: ['franchise_owner'],
        activeOnly: true,
      });
      expect(env.prisma.brandSupplier.deleteMany).toHaveBeenCalledWith({
        where: { id: 'bs-1', franchiseId: 'f1' },
      });
      expect(env.brand).toHaveLength(0);
      const [client, row] = recordFranchiseAudit.mock.calls.at(-1) as any[];
      expect(client).toBe(env.prisma); // the transaction client
      expect(row).toEqual({
        franchiseId: 'f1',
        actorUserId: 'u-owner',
        action: 'franchise.supplier_deleted',
        targetType: 'brand_supplier',
        targetId: 'bs-1',
        details: {},
      });
      // Outlet suppliers are left to the FK (SET NULL): no outlet write here.
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('another franchise’s brand supplier is a 404 SUPPLIER_BRAND_NOT_FOUND; nothing deleted, not audited', async () => {
      const env = withDelete(
        setup({ brand: [brandRow({ franchiseId: 'f2' })] }),
      );
      await expect(removeBs1(env)).rejects.toMatchObject({
        status: 404,
        response: { code: 'SUPPLIER_BRAND_NOT_FOUND' },
      });
      expect(env.brand).toHaveLength(1);
      expect(recordFranchiseAudit).not.toHaveBeenCalled();
    });

    it('with no covered outlet it is 403 FEATURE_NOT_IN_PLAN', async () => {
      const env = withDelete(
        setup({ outlets: [outlet('o1', { coverage: 'grace' })] }),
      );
      await expect(removeBs1(env)).rejects.toMatchObject({
        status: 403,
        response: { code: 'FEATURE_NOT_IN_PLAN' },
      });
      expect(env.prisma.brandSupplier.deleteMany).not.toHaveBeenCalled();
    });
  });
});
