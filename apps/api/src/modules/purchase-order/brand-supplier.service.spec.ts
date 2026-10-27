/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma fake */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

const hqScope = jest.fn<Promise<unknown>, unknown[]>();
const recordFranchiseAudit = jest.fn<Promise<void>, unknown[]>(() =>
  Promise.resolve(),
);
jest.mock('src/lib/franchise', () => ({
  ...jest.requireActual<object>('src/lib/franchise'),
  hqScope: (...a: unknown[]) => hqScope(...a),
  recordFranchiseAudit: (...a: unknown[]) => recordFranchiseAudit(...a),
}));

import { isCiphertextEnvelope } from 'src/lib/crypto';
import { FRANCHISE_ROLES } from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import {
  BrandSupplierService,
  brandSupplierSkip,
} from './brand-supplier.service';
import { openSupplierBank, sealSupplierBank } from './supplier.service';

/**
 * RX-51 brand supplier master (HQ › Suppliers). What these tests hold the
 * service to:
 *
 * - **Access**: reads are open to any franchise member; writes need the
 *   franchise owner (`hqScope` roles `['franchise_owner']`) and at least one
 *   covered outlet (else 403 FEATURE_NOT_IN_PLAN).
 * - **Tenant**: outlets come only from `hqScope` (body ids are passed in to
 *   be intersected, never used directly); each outlet's write runs in that
 *   outlet's own tenant scope (crossTenant off) in its own transaction; the
 *   cross-outlet link read is the one explicit cross-tenant read.
 * - **Template + link**: link adopts the outlet's own supplier by name or
 *   GSTIN, refuses ambiguous/clashing ones with a reason, or creates one;
 *   edits bump the version and reach only linked outlets; unlink touches one
 *   outlet. Bank details travel as the sealed envelope.
 * - **Audit**: franchise rows are `brand_supplier` targets with ids/enums,
 *   never names or phones.
 */

const ENC_KEY = '0123456789abcdef'.repeat(4);
const G = '27AAACR5055K1Z7';
const G2 = '24AAACR5055K1ZD';
const BANK = {
  holder: 'Dairy Direct LLP',
  accountNumber: '001234567890',
  ifsc: 'HDFC0001234',
};

type Outlet = {
  businessId: string;
  name: string;
  slug: string;
  status: string;
  kind: string;
  currency: string;
  timeZone: string;
  relation: 'company' | 'franchisee';
  hqAccess: 'console' | 'manager';
  joinedAt: Date;
  money: boolean;
  coverage: 'covered' | 'grace' | 'uncovered';
  graceUntil: Date | null;
};

const outlet = (id: string, over: Partial<Outlet> = {}): Outlet => ({
  businessId: id,
  name: `Outlet ${id}`,
  slug: id,
  status: 'active',
  kind: 'store',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  relation: 'company',
  hqAccess: 'manager',
  joinedAt: new Date('2026-01-01T00:00:00Z'),
  money: true,
  coverage: 'covered',
  graceUntil: null,
  ...over,
});

const scopeOf = (outlets: Outlet[], role: string) => ({
  franchiseId: 'f1',
  userId: 'u-owner',
  role,
  outlets,
  ids: outlets.map((o) => o.businessId),
  byId: new Map(outlets.map((o) => [o.businessId, o])),
  coverage: { writable: outlets.some((o) => o.coverage === 'covered') },
  reportable: outlets,
  uncovered: [],
  clip: () => null,
});

/** A Prisma-ish `where` matcher: equality, `in`, `not`, `NOT`, `OR`. */
function matches(
  row: Record<string, any>,
  where: Record<string, any>,
): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as any[]).some((w) => matches(row, w));
    if (k === 'NOT') return !matches(row, v);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return (v.in as unknown[]).includes(row[k]);
      if ('not' in v) return row[k] !== v.not;
    }
    return (row[k] ?? null) === (v ?? null);
  });
}

const unique = () => Object.assign(new Error('unique'), { code: 'P2002' });

function brandRow(over: Record<string, any> = {}) {
  return {
    id: 'bs-1',
    franchiseId: 'f1',
    name: 'Dairy Direct',
    nameKey: 'dairy direct',
    code: 'DD',
    contactPerson: 'Ravi',
    phone: '+919876543210',
    email: 'orders@dairy.example',
    address: '12 Milk Lane',
    city: 'Pune',
    pincode: '411001',
    stateCode: '27',
    pan: 'AAACR5055K',
    taxId: G,
    categories: ['dairy'],
    paymentTerms: 'Net 15',
    creditDays: 15,
    ...sealSupplierBank(BANK),
    notes: 'HQ note',
    status: 'active',
    version: 2,
    createdBy: 'u-owner',
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    ...over,
  };
}

function setup(
  opts: {
    outlets?: Outlet[];
    role?: string;
    brand?: Array<Record<string, any>>;
    suppliers?: Array<Record<string, any>>;
  } = {},
) {
  hqScope.mockReset();
  recordFranchiseAudit.mockClear();
  const outlets = opts.outlets ?? [outlet('o1'), outlet('o2')];
  const role = opts.role ?? 'franchise_owner';
  hqScope.mockImplementation(
    async (_p: unknown, _f: unknown, _u: unknown, o: any) => {
      // The real hqScope intersects caller ids with the scope.
      const list = o?.businessIds
        ? outlets.filter((x) =>
            (o.businessIds as string[]).includes(x.businessId),
          )
        : outlets;
      return scopeOf(list, role);
    },
  );

  const brand = opts.brand ?? [brandRow()];
  const suppliers: Array<Record<string, any>> = (opts.suppliers ?? []).map(
    (s) => ({
      brandSupplierId: null,
      brandVersion: null,
      brandSyncedAt: null,
      code: null,
      taxId: null,
      status: 'active',
      ...s,
    }),
  );
  /** The tenant scope each outlet transaction ran in. */
  const txScopes: Array<{ businessId?: string; cross: boolean }> = [];
  const crossReads: Array<{ cross: boolean; where: any }> = [];
  const audits: any[] = [];
  let seq = 0;

  const clashes = (data: Record<string, any>, exceptId?: string) =>
    suppliers.some(
      (r) =>
        r.id !== exceptId &&
        r.businessId === data.businessId &&
        ((data.nameKey && r.nameKey === data.nameKey) ||
          (data.code && r.code === data.code) ||
          (data.brandSupplierId && r.brandSupplierId === data.brandSupplierId)),
    );

  const prisma: any = {
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(async (arg: any) => {
      if (typeof arg !== 'function') return Promise.all(arg);
      txScopes.push({
        businessId: TenantContext.getBusinessId(),
        cross: TenantContext.isCrossTenant(),
      });
      return arg(prisma);
    }),
    brandSupplier: {
      findFirst: jest.fn(async ({ where }: any) => {
        const r = brand.find((b) => matches(b, where));
        return r ? { ...r } : null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        brand.filter((b) => matches(b, { franchiseId: where.franchiseId })),
      ),
      count: jest.fn(
        async ({ where }: any) => brand.filter((b) => matches(b, where)).length,
      ),
      create: jest.fn(async ({ data }: any) => {
        if (
          brand.some(
            (b) =>
              b.franchiseId === data.franchiseId && b.nameKey === data.nameKey,
          )
        ) {
          throw unique();
        }
        const row = {
          id: `bs-${brand.length + 1}`,
          version: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        brand.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = brand.filter((b) => matches(b, where));
        for (const b of hit) {
          const { version, ...rest } = data;
          Object.assign(b, rest);
          if (version?.increment) b.version += version.increment;
        }
        return { count: hit.length };
      }),
    },
    supplier: {
      findFirst: jest.fn(async ({ where }: any) => {
        const r = suppliers.find((s) => matches(s, where));
        return r ? { ...r } : null;
      }),
      findMany: jest.fn(async ({ where }: any) => {
        if (where.businessId?.in) {
          crossReads.push({ cross: TenantContext.isCrossTenant(), where });
        }
        return suppliers
          .filter((s) => matches(s, where))
          .map((s) => ({ ...s }));
      }),
      create: jest.fn(async ({ data }: any) => {
        if (clashes(data)) throw unique();
        const row = { id: `s-new-${++seq}`, ...data };
        suppliers.push(row);
        return { id: row.id };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = suppliers.filter((s) => matches(s, where));
        for (const s of hit) {
          if (clashes({ businessId: s.businessId, ...data }, s.id))
            throw unique();
          Object.assign(s, data);
        }
        return { count: hit.length };
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        audits.push({ ...data, scope: TenantContext.getBusinessId() });
        return data;
      }),
    },
  };
  return {
    service: new BrandSupplierService(prisma),
    prisma,
    brand,
    suppliers,
    txScopes,
    crossReads,
    audits,
    at: (b: string) => suppliers.filter((s) => s.businessId === b),
  };
}

const optsOf = (i: number) => hqScope.mock.calls[i][3] as Record<string, any>;

describe('BrandSupplierService (RX-51)', () => {
  const savedKey = process.env.FIELD_ENCRYPTION_KEY;
  const savedKeys = process.env.FIELD_ENCRYPTION_KEYS;
  beforeEach(() => {
    process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
    delete process.env.FIELD_ENCRYPTION_KEYS;
  });
  afterAll(() => {
    if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = savedKey;
    if (savedKeys !== undefined) process.env.FIELD_ENCRYPTION_KEYS = savedKeys;
  });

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

  describe('link', () => {
    it('body ids go to hqScope to be intersected; an outlet outside the scope is never written', async () => {
      const env = setup({ outlets: [outlet('o1'), outlet('o2')] });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1', 'not-mine'],
        'u-owner',
      );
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
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1', 'paused', 'grace', 'fz-console', 'fz-manager'],
        'u-owner',
      );
      expect(results.map((r) => [r.businessId, r.status, r.reason])).toEqual([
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
      await TenantContext.runCrossTenant(() =>
        env.service.link('f1', 'bs-1', ['o1', 'o2'], 'u-owner'),
      );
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
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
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

    it('adopts an unlinked outlet supplier with the same name (keeps its id and notes)', async () => {
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'dairy  direct',
            nameKey: 'dairy direct',
            notes: 'Own note',
            status: 'inactive',
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
        status: 'adopted',
        supplierId: 's-o1',
      });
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
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'DD Milk',
            nameKey: 'dd milk',
            taxId: G,
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
        status: 'adopted',
        supplierId: 's-o1',
      });
      expect(env.at('o1')[0]).toMatchObject({
        name: 'Dairy Direct',
        brandSupplierId: 'bs-1',
      });
    });

    it('same name with another GSTIN is a conflict, left alone', async () => {
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            taxId: G2,
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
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
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-a',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
          },
          {
            id: 's-b',
            businessId: 'o1',
            name: 'DD Milk',
            nameKey: 'dd milk',
            taxId: G,
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
        status: 'skipped',
        reason: 'conflict',
      });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('a candidate linked to another brand supplier is name_taken', async () => {
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            brandSupplierId: 'bs-other',
            brandVersion: 1,
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
        status: 'skipped',
        reason: 'name_taken',
      });
      expect(env.at('o1')[0].brandSupplierId).toBe('bs-other');
    });

    it('another outlet supplier holding the code is code_taken (adopt path)', async () => {
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
          },
          {
            id: 's-x',
            businessId: 'o1',
            name: 'Other',
            nameKey: 'other',
            code: 'DD',
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
        status: 'skipped',
        reason: 'code_taken',
      });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('a code clash on create (unique violation) is reported code_taken, not thrown', async () => {
      const env = setup({
        outlets: [outlet('o1'), outlet('o2')],
        suppliers: [
          {
            id: 's-x',
            businessId: 'o1',
            name: 'Other',
            nameKey: 'other',
            code: 'DD',
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1', 'o2'],
        'u-owner',
      );
      expect(results.map((r) => [r.businessId, r.status, r.reason])).toEqual([
        ['o1', 'skipped', 'code_taken'],
        ['o2', 'created', null],
      ]);
    });

    it('re-linking an outlet already on this version is unchanged', async () => {
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            brandSupplierId: 'bs-1',
            brandVersion: 2,
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0]).toMatchObject({
        status: 'unchanged',
        supplierId: 's-o1',
      });
      expect(env.prisma.supplier.updateMany).not.toHaveBeenCalled();
    });

    it('the franchise audit row names ids and outcomes, never the supplier’s name or phone', async () => {
      const env = setup({
        outlets: [outlet('o1'), outlet('paused', { status: 'paused' })],
      });
      await env.service.link('f1', 'bs-1', ['o1', 'paused'], 'u-owner');
      const row = recordFranchiseAudit.mock.calls.at(-1)[1] as any;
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

  describe('update', () => {
    const linkedSetup = () =>
      setup({
        outlets: [outlet('o1'), outlet('o2'), outlet('o3')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            code: 'DD',
            brandSupplierId: 'bs-1',
            brandVersion: 2,
            status: 'active',
            notes: 'O1 note',
          },
          // o2 has an unlinked supplier of the same name: an edit must not adopt it.
          {
            id: 's-o2',
            businessId: 'o2',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
          },
          {
            id: 's-o3',
            businessId: 'o3',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            code: 'DD',
            brandSupplierId: 'bs-1',
            brandVersion: 2,
            status: 'inactive',
          },
        ],
      });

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
      expect(results.map((r) => [r.businessId, r.status, r.reason])).toEqual([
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
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            brandSupplierId: 'bs-1',
            brandVersion: 2,
          },
          {
            id: 's-o2',
            businessId: 'o2',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            brandSupplierId: 'bs-1',
            brandVersion: 2,
          },
        ],
      });
      const r = await env.service.unlink('f1', 'bs-1', 'o1', 'u-owner');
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
      const row = recordFranchiseAudit.mock.calls.at(-1)[1] as any;
      expect(row).toMatchObject({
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
      await expect(
        env.service.unlink('f1', 'bs-1', 'o1', 'u-owner'),
      ).rejects.toMatchObject({ status: 404 });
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
          suppliers: [
            {
              id: 's-o1',
              businessId: 'o1',
              name: 'Dairy Direct',
              nameKey: 'dairy direct',
              brandSupplierId: 'bs-1',
              brandVersion: 2,
            },
          ],
        });
        const r = await env.service.unlink('f1', 'bs-1', 'o1', 'u-owner');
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
        expect(
          recordFranchiseAudit.mock.calls.some(
            (c) => (c[1] as any).action === 'franchise.supplier_unlinked',
          ),
        ).toBe(false);
      },
    );
  });

  describe('remove', () => {
    const withDelete = (env: ReturnType<typeof setup>) => {
      env.prisma.brandSupplier.deleteMany = jest.fn(async ({ where }: any) => {
        const i = env.brand.findIndex(
          (b) => b.id === where.id && b.franchiseId === where.franchiseId,
        );
        if (i >= 0) env.brand.splice(i, 1);
        return { count: i >= 0 ? 1 : 0 };
      });
      return env;
    };

    it('the owner deletes it, scoped by franchise; audited with empty details in the transaction', async () => {
      const env = withDelete(setup());
      await env.service.remove('f1', 'bs-1', 'u-owner');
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
      await expect(
        env.service.remove('f1', 'bs-1', 'u-owner'),
      ).rejects.toMatchObject({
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
      await expect(
        env.service.remove('f1', 'bs-1', 'u-owner'),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'FEATURE_NOT_IN_PLAN' },
      });
      expect(env.prisma.brandSupplier.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('adoption details', () => {
    it('adopting keeps the outlet’s own bank details when the brand has none', async () => {
      const own = sealSupplierBank({ ...BANK, accountNumber: '555566667777' });
      const env = setup({
        outlets: [outlet('o1')],
        brand: [brandRow({ bankDetails: null, bankAccountLast4: null })],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            ...own,
          },
        ],
      });
      const { results } = await env.service.link(
        'f1',
        'bs-1',
        ['o1'],
        'u-owner',
      );
      expect(results[0].status).toBe('adopted');
      expect(env.at('o1')[0]).toMatchObject({
        bankDetails: own.bankDetails,
        bankAccountLast4: '7777',
        brandSupplierId: 'bs-1',
      });
      const audit = env.audits.find(
        (a) => a.action === 'supplier.brand_linked',
      );
      expect(audit.details.fields).not.toContain('bank');
    });

    it('adopting when the brand has bank details replaces the outlet’s with the brand envelope', async () => {
      const own = sealSupplierBank({ ...BANK, accountNumber: '555566667777' });
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            ...own,
          },
        ],
      });
      await env.service.link('f1', 'bs-1', ['o1'], 'u-owner');
      expect(env.at('o1')[0].bankDetails).toBe(env.brand[0].bankDetails);
      expect(env.at('o1')[0].bankAccountLast4).toBe('7890');
    });

    it('the tenant audit row names the managed columns the brand replaced (bank once), never values', async () => {
      const env = setup({
        outlets: [outlet('o1')],
        suppliers: [
          {
            id: 's-o1',
            businessId: 'o1',
            // Same name, but the outlet had its own phone and no GSTIN.
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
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
          },
        ],
      });
      await env.service.link('f1', 'bs-1', ['o1'], 'u-owner');
      const audit = env.audits.find(
        (a) => a.action === 'supplier.brand_linked',
      );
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
          {
            id: 's-o1',
            businessId: 'o1',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            brandSupplierId: 'bs-1',
            brandVersion: 1,
          },
          // Linked at an outlet outside the caller's scope: not listed.
          {
            id: 's-zz',
            businessId: 'zz',
            name: 'Dairy Direct',
            nameKey: 'dairy direct',
            brandSupplierId: 'bs-1',
            brandVersion: 2,
          },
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
      const row = recordFranchiseAudit.mock.calls.at(-1)[1] as any;
      expect(row).toMatchObject({
        action: 'franchise.supplier_bank_viewed',
        targetType: 'brand_supplier',
        details: { found: true },
      });
    });
  });
});
