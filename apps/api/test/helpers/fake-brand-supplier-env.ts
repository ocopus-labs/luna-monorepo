/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- hand-built prisma fake */
import { TenantContext } from 'src/lib/tenant';
import { BrandSupplierService } from 'src/modules/purchase-order/brand-supplier.service';
import { sealSupplierBank } from 'src/modules/purchase-order/supplier.service';
import { hqScope, recordFranchiseAudit } from './franchise-scope-mock';

/**
 * RX-51 brand supplier master (HQ › Suppliers): the hand-built Prisma fake
 * and fixtures the `brand-supplier-*.spec.ts` files share. Specs mock
 * `src/modules/prisma/prisma.service` and `src/lib/franchise` (through
 * `franchise-scope-mock.ts`) themselves, before importing this.
 *
 * What the fake models: the brand rows and the outlets' supplier rows, a
 * Prisma-ish `where` matcher, the unique constraints (name key, code, brand
 * link per outlet) as P2002, the tenant scope every interactive transaction
 * ran in (`txScopes`), the cross-outlet link reads (`crossReads`) and the
 * tenant audit rows with the scope they were written in.
 */

export { hqScope, recordFranchiseAudit };

export const ENC_KEY = '0123456789abcdef'.repeat(4);
export const G = '27AAACR5055K1Z7';
export const G2 = '24AAACR5055K1ZD';
export const BANK = {
  holder: 'Dairy Direct LLP',
  accountNumber: '001234567890',
  ifsc: 'HDFC0001234',
};

export type Outlet = {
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
  /** Pricing v4: what covers it (`company` = a founder's outlet on Growth+). */
  coverageScope: 'franchise' | 'company' | null;
  /** Pricing v4: a founder-owned company outlet. */
  companyOutlet: boolean;
  graceUntil: Date | null;
};

type Row = Record<string, any>;

export const outlet = (id: string, over: Partial<Outlet> = {}): Outlet => {
  const relation = over.relation ?? 'company';
  const coverage = over.coverage ?? 'covered';
  return {
    // A covered franchisee outlet is on Enterprise; a covered company one may
    // be on Growth (pricing v4).
    coverageScope:
      coverage !== 'covered'
        ? null
        : relation === 'franchisee'
          ? 'franchise'
          : 'company',
    companyOutlet: relation === 'company',
    ...base(id),
    ...over,
  };
};

const base = (id: string) => ({
  businessId: id,
  name: `Outlet ${id}`,
  slug: id,
  status: 'active',
  kind: 'store',
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  relation: 'company' as Outlet['relation'],
  hqAccess: 'manager' as Outlet['hqAccess'],
  joinedAt: new Date('2026-01-01T00:00:00Z'),
  money: true,
  coverage: 'covered' as const,
  graceUntil: null,
});

const scopeOf = (outlets: Outlet[], role: string) => ({
  franchiseId: 'f1',
  userId: 'u-owner',
  role,
  outlets,
  ids: outlets.map((o) => o.businessId),
  byId: new Map(outlets.map((o) => [o.businessId, o])),
  // Pricing v4 H1: with franchisees, only an Enterprise outlet writes.
  coverage: {
    writable: outlets.some(
      (o) =>
        o.coverage === 'covered' &&
        (outlets.every((x) => x.companyOutlet) ||
          o.coverageScope === 'franchise'),
    ),
  },
  reportable: outlets,
  uncovered: [],
  clip: () => null,
});

const isOperator = (v: unknown): v is Row =>
  !!v && typeof v === 'object' && !(v instanceof Date);

function matchesOperator(row: Row, k: string, v: Row): boolean | undefined {
  if ('in' in v) return (v.in as unknown[]).includes(row[k]);
  if ('not' in v) return row[k] !== v.not;
  return undefined;
}

function matchesKey(row: Row, k: string, v: any): boolean {
  if (k === 'OR') return (v as Row[]).some((w) => matches(row, w));
  if (k === 'NOT') return !matches(row, v);
  const op = isOperator(v) ? matchesOperator(row, k, v) : undefined;
  if (op !== undefined) return op;
  return (row[k] ?? null) === (v ?? null);
}

/** A Prisma-ish `where` matcher: equality, `in`, `not`, `NOT`, `OR`. */
export function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => matchesKey(row, k, v));
}

const unique = () => Object.assign(new Error('unique'), { code: 'P2002' });

export function brandRow(over: Row = {}) {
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

/** An outlet's own supplier row (`businessId` defaults to o1). */
export const ownSupplier = (id: string, name: string, over: Row = {}): Row => ({
  id,
  businessId: 'o1',
  name,
  nameKey: name.toLowerCase(),
  ...over,
});

/** An outlet supplier linked to bs-1 at `version`. */
export const linkedSupplier = (
  id: string,
  businessId: string,
  version = 2,
  over: Row = {},
): Row =>
  ownSupplier(id, 'Dairy Direct', {
    businessId,
    brandSupplierId: 'bs-1',
    brandVersion: version,
    ...over,
  });

export interface SetupOpts {
  outlets?: Outlet[];
  role?: string;
  brand?: Row[];
  suppliers?: Row[];
}

/** The real hqScope intersects caller ids with the scope. */
function stubScope(outlets: Outlet[], role: string): void {
  hqScope.mockReset();
  recordFranchiseAudit.mockClear();
  hqScope.mockImplementation(
    async (_p: unknown, _f: unknown, _u: unknown, o: any) => {
      const ids = o?.businessIds as string[] | undefined;
      const list = ids
        ? outlets.filter((x) => ids.includes(x.businessId))
        : outlets;
      return scopeOf(list, role);
    },
  );
}

const supplierDefaults = (s: Row): Row => ({
  brandSupplierId: null,
  brandVersion: null,
  brandSyncedAt: null,
  code: null,
  taxId: null,
  status: 'active',
  ...s,
});

/** The outlet supplier unique keys: name key, code, one brand link. */
const sameKey = (r: Row, data: Row) =>
  (data.nameKey && r.nameKey === data.nameKey) ||
  (data.code && r.code === data.code) ||
  (data.brandSupplierId && r.brandSupplierId === data.brandSupplierId);

const clashesIn = (suppliers: Row[], data: Row, exceptId?: string) =>
  suppliers.some(
    (r) =>
      r.id !== exceptId && r.businessId === data.businessId && sameKey(r, data),
  );

/** What the fake records about scope while the service runs. */
interface Trace {
  txScopes: Array<{ businessId?: string; cross: boolean }>;
  crossReads: Array<{ cross: boolean; where: any }>;
  audits: any[];
}

const nameTaken = (brand: Row[], data: Row) =>
  brand.some(
    (b) => b.franchiseId === data.franchiseId && b.nameKey === data.nameKey,
  );

function brandModel(brand: Row[]) {
  return {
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
      if (nameTaken(brand, data)) throw unique();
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
      const { version, ...rest } = data;
      for (const b of hit) {
        Object.assign(b, rest);
        if (version?.increment) b.version += version.increment;
      }
      return { count: hit.length };
    }),
  };
}

function supplierModel(suppliers: Row[], trace: Trace) {
  let seq = 0;
  return {
    findFirst: jest.fn(async ({ where }: any) => {
      const r = suppliers.find((s) => matches(s, where));
      return r ? { ...r } : null;
    }),
    findMany: jest.fn(async ({ where }: any) => {
      if (where.businessId?.in) {
        trace.crossReads.push({ cross: TenantContext.isCrossTenant(), where });
      }
      return suppliers.filter((s) => matches(s, where)).map((s) => ({ ...s }));
    }),
    create: jest.fn(async ({ data }: any) => {
      if (clashesIn(suppliers, data)) throw unique();
      const row = { id: `s-new-${++seq}`, ...data };
      suppliers.push(row);
      return { id: row.id };
    }),
    updateMany: jest.fn(supplierUpdate(suppliers)),
  };
}

/** `supplier.updateMany`: each hit row must stay unique in its outlet. */
function supplierUpdate(suppliers: Row[]) {
  return async ({ where, data }: any) => {
    const hit = suppliers.filter((s) => matches(s, where));
    for (const s of hit) {
      if (clashesIn(suppliers, { businessId: s.businessId, ...data }, s.id)) {
        throw unique();
      }
      Object.assign(s, data);
    }
    return { count: hit.length };
  };
}

function prismaFake(brand: Row[], suppliers: Row[], trace: Trace) {
  const prisma: any = {
    $queryRaw: jest.fn(async () => []),
    $transaction: jest.fn(async (arg: any) => {
      if (typeof arg !== 'function') return Promise.all(arg);
      trace.txScopes.push({
        businessId: TenantContext.getBusinessId(),
        cross: TenantContext.isCrossTenant(),
      });
      return arg(prisma);
    }),
    brandSupplier: brandModel(brand),
    supplier: supplierModel(suppliers, trace),
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        trace.audits.push({ ...data, scope: TenantContext.getBusinessId() });
        return data;
      }),
    },
  };
  return prisma;
}

export function setup(opts: SetupOpts = {}) {
  stubScope(
    opts.outlets ?? [outlet('o1'), outlet('o2')],
    opts.role ?? 'franchise_owner',
  );
  const brand = opts.brand ?? [brandRow()];
  const suppliers = (opts.suppliers ?? []).map(supplierDefaults);
  const trace: Trace = { txScopes: [], crossReads: [], audits: [] };
  const prisma = prismaFake(brand, suppliers, trace);
  return {
    service: new BrandSupplierService(prisma),
    prisma,
    brand,
    suppliers,
    ...trace,
    at: (b: string) => suppliers.filter((s) => s.businessId === b),
  };
}

export type Env = ReturnType<typeof setup>;

/** The options the i-th `hqScope` call was made with. */
export const optsOf = (i: number) =>
  hqScope.mock.calls[i][3] as Record<string, any>;

/** The last franchise audit row. */
export const lastFranchiseAudit = () =>
  recordFranchiseAudit.mock.calls.at(-1)[1] as any;

/** HQ links bs-1 into `ids` as the owner. */
export const linkInto = (env: Env, ids: string[]) =>
  env.service.link('f1', 'bs-1', ids, 'u-owner');

/** One covered outlet o1 holding `suppliers`; links bs-1 into it. */
export async function linkO1(suppliers: Row[], brand?: Row[]) {
  const env = setup({ outlets: [outlet('o1')], suppliers, brand });
  const { results } = await linkInto(env, ['o1']);
  return { env, result: results[0] };
}

/** Each result: [outlet, status, reason]. */
export const outcomes = (
  results: Array<{ businessId: string; status: string; reason: string | null }>,
) => results.map((r) => [r.businessId, r.status, r.reason]);

/**
 * The bank envelope key for the whole describe: set before each test, the
 * caller's own key restored after all.
 */
export function useEncryptionKey(): void {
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
}
