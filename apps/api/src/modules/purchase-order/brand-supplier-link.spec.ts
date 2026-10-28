/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/franchise', () =>
  jest
    .requireActual('../../../test/helpers/franchise-scope-mock')
    .franchiseModuleMock(),
);

import { isCiphertextEnvelope } from 'src/lib/crypto';
import { TenantContext } from 'src/lib/tenant';
import { brandSupplierSkip } from './brand-supplier.service';
import { openSupplierBank } from './supplier.service';
import {
  BANK,
  G,
  hqScope,
  lastFranchiseAudit,
  linkInto,
  outcomes,
  outlet,
  setup,
  useEncryptionKey,
} from '../../../test/helpers/fake-brand-supplier-env';

/**
 * RX-51 brand supplier master: linking into outlets — which outlets, in
 * which tenant scope, and what lands there.
 *
 * - **Tenant**: outlets come only from `hqScope` (body ids are passed in to
 *   be intersected, never used directly); each outlet's write runs in that
 *   outlet's own tenant scope (crossTenant off) in its own transaction.
 * - Bank details travel as the sealed envelope.
 * - **Audit**: ids and outcomes, never names or phones.
 *
 * The fake is `test/helpers/fake-brand-supplier-env.ts`.
 */

describe('BrandSupplierService (RX-51)', () => {
  useEncryptionKey();

  describe('link', () => {
    it('body ids go to hqScope to be intersected; an outlet outside the scope is never written', async () => {
      const env = setup({ outlets: [outlet('o1'), outlet('o2')] });
      const { results } = await linkInto(env, ['o1', 'not-mine']);
      const linkCall = hqScope.mock.calls.find(
        (c) => (c[3] as any)?.businessIds,
      );
      expect((linkCall[3] as any).businessIds).toEqual(['o1', 'not-mine']);
      expect((linkCall[3] as any).roles).toEqual(['franchise_owner']);
      expect(results.map((r) => r.businessId)).toEqual(['o1']);
      expect(env.suppliers.every((s) => s.businessId === 'o1')).toBe(true);
    });

    it('skips paused, uncovered and console-only franchisee outlets with a reason', async () => {
      const env = setup({
        outlets: [
          outlet('o1'),
          outlet('paused', { status: 'paused' }),
          outlet('grace', { coverage: 'grace' }),
          outlet('fz-console', { relation: 'franchisee', hqAccess: 'console' }),
          outlet('fz-manager', { relation: 'franchisee', hqAccess: 'manager' }),
        ],
      });
      const { results } = await linkInto(env, [
        'o1',
        'paused',
        'grace',
        'fz-console',
        'fz-manager',
      ]);
      expect(outcomes(results)).toEqual([
        ['o1', 'created', null],
        ['paused', 'skipped', 'inactive'],
        ['grace', 'skipped', 'not_covered'],
        ['fz-console', 'skipped', 'console_access'],
        ['fz-manager', 'created', null],
      ]);
      expect(env.suppliers.map((s) => s.businessId).sort()).toEqual([
        'fz-manager',
        'o1',
      ]);
      expect(brandSupplierSkip(outlet('x', { status: 'closing' }) as any)).toBe(
        'inactive',
      );
    });

    it('each outlet write runs in that outlet’s tenant scope with crossTenant off, one transaction each', async () => {
      const env = setup({ outlets: [outlet('o1'), outlet('o2')] });
      // Even from a cross-tenant caller context, the outlet write is scoped.
      await TenantContext.runCrossTenant(() => linkInto(env, ['o1', 'o2']));
      expect(env.txScopes).toEqual([
        { businessId: 'o1', cross: false },
        { businessId: 'o2', cross: false },
      ]);
      // Each outlet's tenant audit row is written in its own scope.
      expect(env.audits.map((a) => [a.businessId, a.scope, a.action])).toEqual([
        ['o1', 'o1', 'supplier.brand_linked'],
        ['o2', 'o2', 'supplier.brand_linked'],
      ]);
    });

    it('creates the outlet supplier with the brand fields and the same sealed bank envelope', async () => {
      const env = setup({ outlets: [outlet('o1')] });
      const { results } = await linkInto(env, ['o1']);
      expect(results[0]).toMatchObject({
        status: 'created',
        name: 'Outlet o1',
      });
      const [s] = env.at('o1');
      expect(s).toMatchObject({
        businessId: 'o1',
        name: 'Dairy Direct',
        nameKey: 'dairy direct',
        code: 'DD',
        taxId: G,
        brandSupplierId: 'bs-1',
        brandVersion: 2,
        status: 'active',
        createdBy: 'u-owner',
        bankAccountLast4: '7890',
      });
      expect(s.bankDetails).toBe(env.brand[0].bankDetails);
      expect(isCiphertextEnvelope(s.bankDetails)).toBe(true);
      expect(openSupplierBank(s.bankDetails)).toEqual(BANK);
      // HQ's notes are not the outlet's.
      expect(s.notes).toBeUndefined();
    });

    it('the franchise audit row names ids and outcomes, never the supplier’s name or phone', async () => {
      const env = setup({
        outlets: [outlet('o1'), outlet('paused', { status: 'paused' })],
      });
      await linkInto(env, ['o1', 'paused']);
      const row = lastFranchiseAudit();
      expect(row).toMatchObject({
        franchiseId: 'f1',
        actorUserId: 'u-owner',
        action: 'franchise.supplier_linked',
        targetType: 'brand_supplier',
        targetId: 'bs-1',
        details: { version: 2, linked: ['o1'], skipped: ['paused'] },
      });
      const text = JSON.stringify(row.details);
      for (const pii of [
        'Dairy Direct',
        '9876543210',
        'orders@dairy',
        '001234567890',
        'Ravi',
      ]) {
        expect(text).not.toContain(pii);
      }
    });
  });
});
