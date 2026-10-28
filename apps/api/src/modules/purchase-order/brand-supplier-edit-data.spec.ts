/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/franchise', () =>
  jest
    .requireActual('../../../test/helpers/franchise-scope-mock')
    .franchiseModuleMock(),
);

import { isCiphertextEnvelope } from 'src/lib/crypto';
import type { UpdateBrandSupplierDto } from './dto/brand-supplier.dto';
import {
  BANK,
  G2,
  linkedSupplier,
  outlet,
  recordFranchiseAudit,
  setup,
  useEncryptionKey,
} from '../../../test/helpers/fake-brand-supplier-env';

/**
 * CS-1b characterization (recorded against the RX-51 code before the
 * refactor): exactly what a brand edit writes to the brand row, in which
 * key order, and which field names its franchise audit row lists (in
 * order, bank once, `nameKey` and `version` left out).
 */

const editOf = (dto: UpdateBrandSupplierDto) => {
  const env = setup({
    outlets: [outlet('o1')],
    suppliers: [linkedSupplier('s-o1', 'o1', 2, { code: 'DD' })],
  });
  return { env, run: env.service.update('f1', 'bs-1', dto, 'u-owner') };
};

const brandData = (env: ReturnType<typeof setup>) =>
  env.prisma.brandSupplier.updateMany.mock.calls[0][0].data;

const auditedFields = () =>
  (
    recordFranchiseAudit.mock.calls.find(
      (c) => (c[1] as any).action === 'franchise.supplier_updated',
    )[1] as any
  ).details;

/** The written data with the sealed bank envelope replaced by a marker. */
const sealedMarked = (data: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(data).map(([k, v]) => [
      k,
      k === 'bankDetails' && isCiphertextEnvelope(v as string) ? '<sealed>' : v,
    ]),
  );

describe('BrandSupplierService.update — what an edit writes (CS-1b)', () => {
  useEncryptionKey();
  beforeEach(() => recordFranchiseAudit.mockClear());

  it('every field: the brand row data in order, the audit field list in order', async () => {
    const { env, run } = editOf({
      name: '  Dairy   Direct  Foods ',
      code: 'ddf',
      contactPerson: 'Meera',
      phone: '9000000001',
      email: 'NEW@Dairy.Example',
      address: '14 Milk Lane',
      city: 'Mumbai',
      pincode: '400001',
      taxId: G2,
      categories: ['dairy', 'cheese', 'dairy'],
      paymentTerms: 'Net 30',
      creditDays: 30,
      bank: { ...BANK, accountNumber: '999988887777' },
      notes: 'HQ note 2',
      status: 'inactive',
    });
    await run;
    const data = brandData(env);
    expect(Object.keys(data)).toEqual([
      'name',
      'nameKey',
      'code',
      'contactPerson',
      'phone',
      'email',
      'address',
      'city',
      'pincode',
      'stateCode',
      'pan',
      'taxId',
      'categories',
      'paymentTerms',
      'creditDays',
      'bankDetails',
      'bankAccountLast4',
      'notes',
      'status',
      'version',
    ]);
    expect(sealedMarked(data)).toMatchSnapshot();
    expect(auditedFields()).toMatchSnapshot();
  });

  it('nothing sent: only the version moves; the audit lists no field', async () => {
    const { env, run } = editOf({});
    await run;
    expect(brandData(env)).toEqual({ version: { increment: 1 } });
    expect(auditedFields()).toEqual({ version: 3, fields: [] });
  });

  it('nulls: email and phone cleared, bank removed, categories emptied', async () => {
    const { env, run } = editOf({
      email: null,
      phone: null,
      bank: null,
      categories: [],
    });
    await run;
    expect(brandData(env)).toEqual({
      phone: null,
      email: null,
      categories: [],
      bankDetails: null,
      bankAccountLast4: null,
      version: { increment: 1 },
    });
    expect(auditedFields().fields).toEqual([
      'phone',
      'email',
      'categories',
      'bank',
    ]);
  });

  it('a status sent but unchanged is not audited as a status change', async () => {
    const { run } = editOf({ status: 'active' });
    await run;
    expect(auditedFields()).toEqual({ version: 3, fields: ['status'] });
  });
});
