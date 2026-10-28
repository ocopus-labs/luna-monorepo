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
import { FRANCHISE_ROLES } from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import {
  BANK,
  brandRow,
  lastFranchiseAudit,
  linkedSupplier,
  optsOf,
  outlet,
  recordFranchiseAudit,
  setup,
  useEncryptionKey,
} from '../../../test/helpers/fake-brand-supplier-env';

/**
 * RX-51 brand supplier master (HQ › Suppliers): access, create and reads.
 *
 * - **Access**: reads are open to any franchise member; writes need the
 *   franchise owner (`hqScope` roles `['franchise_owner']`) and at least one
 *   covered outlet (else 403 FEATURE_NOT_IN_PLAN).
 * - Bank details are stored as the sealed envelope and shown as last 4 only
 *   to roles that see money.
 * - **Audit**: franchise rows are `brand_supplier` targets with ids/enums,
 *   never names or phones.
 *
 * The fake is `test/helpers/fake-brand-supplier-env.ts`.
 */

describe('BrandSupplierService (RX-51)', () => {
  useEncryptionKey();

  describe('access', () => {
    it('reads need membership: hqScope with the MEMBER roles', async () => {
      const env = setup({ role: 'viewer' });
      const res = await env.service.list('f1', 'u-v', { limit: 50, offset: 0 });
      expect(optsOf(0).roles).toEqual(FRANCHISE_ROLES.MEMBER);
      expect(res.canEdit).toBe(false);
      expect(res.suppliers[0].bankAccountLast4).toBe('7890');
      await env.service.get('f1', 'bs-1', 'u-v');
      expect(optsOf(1).roles).toEqual(FRANCHISE_ROLES.MEMBER);
    });

    it('a role that does not see money gets no bank last 4', async () => {
      // Every stored member role sees money today; the view gate is checked
      // with a role outside FRANCHISE_ROLES.MONEY.
      const env = setup({ role: 'auditor' });
      const res = await env.service.list('f1', 'u-x', { limit: 50, offset: 0 });
      expect(res.suppliers[0].bankAccountLast4).toBeNull();
      const one = await env.service.get('f1', 'bs-1', 'u-x');
      expect(one.bankAccountLast4).toBeNull();
      // The sealed envelope is never in a view.
      expect(JSON.stringify(res)).not.toContain(env.brand[0].bankDetails);
    });

    it('writes need the owner (roles franchise_owner, active outlets)', async () => {
      const env = setup();
      await env.service.create('f1', { name: 'Fresh Farms' }, 'u-owner');
      expect(optsOf(0)).toMatchObject({
        roles: ['franchise_owner'],
        activeOnly: true,
      });
    });

    it('a write with no covered outlet is 403 FEATURE_NOT_IN_PLAN; nothing written', async () => {
      const env = setup({
        outlets: [
          outlet('o1', { coverage: 'grace' }),
          outlet('o2', { coverage: 'uncovered' }),
        ],
      });
      for (const call of [
        () => env.service.create('f1', { name: 'X' }, 'u-owner'),
        () => env.service.update('f1', 'bs-1', { notes: 'x' }, 'u-owner'),
        () => env.service.link('f1', 'bs-1', ['o1'], 'u-owner'),
        () => env.service.unlink('f1', 'bs-1', 'o1', 'u-owner'),
      ]) {
        await expect(call()).rejects.toMatchObject({
          status: 403,
          response: { code: 'FEATURE_NOT_IN_PLAN' },
        });
      }
      expect(env.prisma.brandSupplier.create).not.toHaveBeenCalled();
      expect(env.prisma.brandSupplier.updateMany).not.toHaveBeenCalled();
      expect(env.prisma.supplier.create).not.toHaveBeenCalled();
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('another franchise’s brand supplier is a 404', async () => {
      const env = setup({ brand: [brandRow({ franchiseId: 'f2' })] });
      await expect(env.service.get('f1', 'bs-1', 'u')).rejects.toMatchObject({
        status: 404,
        response: { code: 'SUPPLIER_BRAND_NOT_FOUND' },
      });
      await expect(
        env.service.link('f1', 'bs-1', ['o1'], 'u'),
      ).rejects.toMatchObject({
        status: 404,
      });
      expect(env.prisma.supplier.create).not.toHaveBeenCalled();
    });
  });

  describe('create and reads', () => {
    it('create seals the bank, writes the franchise audit in the transaction without values', async () => {
      const env = setup();
      const dto = await env.service.create(
        'f1',
        {
          name: '  Fresh   Farms ',
          code: 'ff',
          phone: '+919811112222',
          bank: BANK,
        },
        'u-owner',
      );
      const row = env.brand.at(-1);
      expect(row).toMatchObject({
        franchiseId: 'f1',
        name: 'Fresh Farms',
        nameKey: 'fresh farms',
        code: 'FF',
      });
      expect(isCiphertextEnvelope(row.bankDetails)).toBe(true);
      expect(dto.bankAccountLast4).toBe('7890');
      const [client, audit] = recordFranchiseAudit.mock.calls.at(-1) as any[];
      expect(client).toBe(env.prisma); // the transaction client
      expect(audit).toMatchObject({
        action: 'franchise.supplier_created',
        targetType: 'brand_supplier',
        details: { bank: true, hasCode: true },
      });
      expect(JSON.stringify(audit.details)).not.toMatch(/Fresh|9811112222/);
    });

    it('the link read happens inside runCrossTenant, only over the scope’s outlets', async () => {
      const env = setup({
        outlets: [outlet('o1'), outlet('o2')],
        suppliers: [
          linkedSupplier('s-o1', 'o1', 1),
          // Linked at an outlet outside the caller's scope: not listed.
          linkedSupplier('s-zz', 'zz', 2),
        ],
      });
      const res = await env.service.list('f1', 'u-owner', {
        limit: 50,
        offset: 0,
      });
      expect(env.crossReads).toHaveLength(1);
      expect(env.crossReads[0].cross).toBe(true);
      expect(env.crossReads[0].where.businessId.in).toEqual(['o1', 'o2']);
      expect(res.suppliers[0].links).toEqual([
        expect.objectContaining({
          businessId: 'o1',
          supplierId: 's-o1',
          state: 'out_of_date',
        }),
      ]);
      expect(TenantContext.isCrossTenant()).toBe(false);
    });

    it('bankDetails is owner-only and audited without the value', async () => {
      const env = setup();
      const bank = await env.service.bankDetails('f1', 'bs-1', 'u-owner');
      expect(bank).toEqual(BANK);
      expect(optsOf(0).roles).toEqual(['franchise_owner']);
      expect(lastFranchiseAudit()).toMatchObject({
        action: 'franchise.supplier_bank_viewed',
        targetType: 'brand_supplier',
        details: { found: true },
      });
    });
  });
});
