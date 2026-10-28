/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/franchise', () =>
  jest
    .requireActual('../../../test/helpers/franchise-scope-mock')
    .franchiseModuleMock(),
);

import { sealSupplierBank } from './supplier.service';
import {
  BANK,
  G,
  G2,
  brandRow,
  linkInto,
  linkO1,
  linkedSupplier,
  outcomes,
  outlet,
  ownSupplier,
  setup,
  useEncryptionKey,
} from '../../../test/helpers/fake-brand-supplier-env';

/**
 * RX-51 brand supplier master: linking adopts the outlet's own supplier by
 * name or GSTIN, refuses ambiguous or clashing ones with a reason, or
 * creates one. Adoption keeps the outlet's id and notes; the brand's bank
 * envelope replaces the outlet's only when the brand has one. The fake is
 * `test/helpers/fake-brand-supplier-env.ts`.
 */

const DAIRY = () => ownSupplier('s-o1', 'Dairy Direct');
const OTHER_DD = () => ownSupplier('s-x', 'Other', { code: 'DD' });

describe('BrandSupplierService (RX-51)', () => {
  useEncryptionKey();

  describe('link', () => {
    it('adopts an unlinked outlet supplier with the same name (keeps its id and notes)', async () => {
      const { env, result } = await linkO1([
        ownSupplier('s-o1', 'dairy  direct', {
          nameKey: 'dairy direct',
          notes: 'Own note',
          status: 'inactive',
        }),
      ]);
      expect(result).toMatchObject({ status: 'adopted', supplierId: 's-o1' });
      expect(env.at('o1')).toHaveLength(1);
      expect(env.at('o1')[0]).toMatchObject({
        id: 's-o1',
        name: 'Dairy Direct',
        taxId: G,
        brandSupplierId: 'bs-1',
        brandVersion: 2,
        notes: 'Own note',
        // link copies status
        status: 'active',
      });
      expect(env.prisma.supplier.create).not.toHaveBeenCalled();
    });

    it('adopts by GSTIN when the outlet named it differently', async () => {
      const { env, result } = await linkO1([
        ownSupplier('s-o1', 'DD Milk', { taxId: G }),
      ]);
      expect(result).toMatchObject({ status: 'adopted', supplierId: 's-o1' });
      expect(env.at('o1')[0]).toMatchObject({
        name: 'Dairy Direct',
        brandSupplierId: 'bs-1',
      });
    });

    it('same name with another GSTIN is a conflict, left alone', async () => {
      const { env, result } = await linkO1([
        ownSupplier('s-o1', 'Dairy Direct', { taxId: G2 }),
      ]);
      expect(result).toMatchObject({
        status: 'skipped',
        reason: 'conflict',
        supplierId: null,
      });
      expect(env.at('o1')[0]).toMatchObject({
        taxId: G2,
        brandSupplierId: null,
      });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('two candidates (one by name, one by GSTIN) is a conflict', async () => {
      const { env, result } = await linkO1([
        ownSupplier('s-a', 'Dairy Direct'),
        ownSupplier('s-b', 'DD Milk', { taxId: G }),
      ]);
      expect(result).toMatchObject({ status: 'skipped', reason: 'conflict' });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('a candidate linked to another brand supplier is name_taken', async () => {
      const { env, result } = await linkO1([
        linkedSupplier('s-o1', 'o1', 1, { brandSupplierId: 'bs-other' }),
      ]);
      expect(result).toMatchObject({ status: 'skipped', reason: 'name_taken' });
      expect(env.at('o1')[0].brandSupplierId).toBe('bs-other');
    });

    it('another outlet supplier holding the code is code_taken (adopt path)', async () => {
      const { env, result } = await linkO1([DAIRY(), OTHER_DD()]);
      expect(result).toMatchObject({ status: 'skipped', reason: 'code_taken' });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('a code clash on create (unique violation) is reported code_taken, not thrown', async () => {
      const env = setup({
        outlets: [outlet('o1'), outlet('o2')],
        suppliers: [OTHER_DD()],
      });
      const { results } = await linkInto(env, ['o1', 'o2']);
      expect(outcomes(results)).toEqual([
        ['o1', 'skipped', 'code_taken'],
        ['o2', 'created', null],
      ]);
    });

    it('re-linking an outlet already on this version is unchanged', async () => {
      const { env, result } = await linkO1([linkedSupplier('s-o1', 'o1')]);
      expect(result).toMatchObject({ status: 'unchanged', supplierId: 's-o1' });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('adoption details', () => {
    const ownBank = () =>
      sealSupplierBank({ ...BANK, accountNumber: '555566667777' });
    const linkedAudit = (audits: any[]) =>
      audits.find((a) => a.action === 'supplier.brand_linked');

    it('adopting keeps the outlet’s own bank details when the brand has none', async () => {
      const own = ownBank();
      const { env, result } = await linkO1(
        [ownSupplier('s-o1', 'Dairy Direct', { ...own })],
        [brandRow({ bankDetails: null, bankAccountLast4: null })],
      );
      expect(result.status).toBe('adopted');
      expect(env.at('o1')[0]).toMatchObject({
        bankDetails: own.bankDetails,
        bankAccountLast4: '7777',
        brandSupplierId: 'bs-1',
      });
      expect(linkedAudit(env.audits).details.fields).not.toContain('bank');
    });

    it('adopting when the brand has bank details replaces the outlet’s with the brand envelope', async () => {
      const { env } = await linkO1([
        ownSupplier('s-o1', 'Dairy Direct', { ...ownBank() }),
      ]);
      expect(env.at('o1')[0].bankDetails).toBe(env.brand[0].bankDetails);
      expect(env.at('o1')[0].bankAccountLast4).toBe('7890');
    });

    it('the tenant audit row names the managed columns the brand replaced (bank once), never values', async () => {
      const { env } = await linkO1([
        // Same name, but the outlet had its own phone and no GSTIN.
        ownSupplier('s-o1', 'Dairy Direct', {
          code: 'DD',
          contactPerson: 'Ravi',
          phone: '+919111111111',
          email: 'orders@dairy.example',
          address: '12 Milk Lane',
          city: 'Pune',
          pincode: '411001',
          stateCode: '27',
          pan: 'AAACR5055K',
          categories: ['dairy'],
          paymentTerms: 'Net 15',
          creditDays: 15,
        }),
      ]);
      const audit = linkedAudit(env.audits);
      expect(audit).toMatchObject({
        businessId: 'o1',
        scope: 'o1',
        details: { brandSupplierId: 'bs-1', adopted: true },
      });
      expect([...audit.details.fields].sort()).toEqual([
        'bank',
        'phone',
        'taxId',
      ]);
      const text = JSON.stringify(audit.details);
      for (const v of ['9111111111', '9876543210', G, '001234567890']) {
        expect(text).not.toContain(v);
      }
    });
  });
});
