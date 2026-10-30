/**
 * The shape of a seeded clothing chain. Two specs share one seed
 * (`seed.ts`): the RX-15 "Trendz Fashion" demo (`data.ts`, `TRENDZ`) and
 * the owner brand seed (`brand-data.ts`, `brandSpec`). Everything the seed
 * writes is derived from a spec: ids (UUID v5 of fixed names), slugs,
 * emails, the catalog, buying, transfers and the sales history, so a re-run
 * finds its own rows and a purge deletes exactly these tenants.
 */

export interface DemoOutlet {
  key: string;
  name: string;
  kind: 'warehouse' | 'store';
  /** Invoice / challan series prefix (distinct per outlet on one GSTIN). */
  prefix: string;
  gstin: string;
  state: string;
  city: string;
  street: string;
  postalCode: string;
  /** Relative footfall (bills per day ≈ billsPerDay × weight × day factor). */
  weight: number;
  /** The area manager's key (`DemoSpec.areaManagers`). */
  area: string;
  /** The map pin (city centre is fine). */
  lat?: number;
  lng?: number;
}

/** A seeded person. Emails are always on a reserved test domain. */
export interface DemoUser {
  key: string;
  name: string;
  email: string;
}

export interface DemoStyle {
  id: string;
  category: string;
  name: string;
  /** Style code: the `{style}` token of the SKU pattern. */
  style: string;
  hsn: string;
  /** The item's configured rate (apparel/footwear slabs override it). */
  rate: number;
  /** The tag price (GST inside); ≤ MRP. */
  price: number;
  mrp: number;
  sizes: string[] | null;
  colours: string[];
  /** Which supplier the warehouse buys it from (`DemoSpec.suppliers` key). */
  supplier: string;
}

export interface DemoSupplier {
  name: string;
  code: string;
  stateCode: string;
  gstin: string;
  city: string;
  pincode: string;
  address: string;
  creditDays: number;
  /** Made-up bank details (sealed by the supplier service). */
  bank?: { holder: string; accountNumber: string; ifsc: string };
}

export interface DemoBuyer {
  key: string;
  outlet: string;
  name: string;
  gstin: string;
  phone: string;
  address: {
    street: string;
    city: string;
    state: string;
    postalCode: string;
  };
  /** RX-31: buys on account up to this limit (brand seed only). */
  creditLimit?: number;
  creditDays?: number;
}

export interface OutletTeam {
  manager: DemoUser;
  /** Salespeople (STAFF, 1 % commission). */
  cashiers: DemoUser[];
  /** ACCOUNTANT at this outlet only. */
  accountants: DemoUser[];
}

/** A transfer made after the opening stock (fixed day and stage). */
export interface LaterTransfer {
  key: string;
  from: string;
  to: string;
  styleId: string;
  /** Only these sizes (all when unset). */
  sizes?: string[];
  qty: number;
  stage: 'requested' | 'in_transit' | 'received' | 'discrepancy';
  note: string;
  /** Days before today, IST clock time; unset = now (live). */
  at?: { daysAgo: number; hh: number; mm?: number };
}

export interface DemoSpec {
  /** For log lines: "Trendz demo", "Neelvastra brand". */
  label: string;
  /** Slug, idempotency-key and email prefix. */
  prefix: string;
  /** Bumped when the shape changes: an older seed is re-seeded. */
  version: number;
  /** Written into every outlet's and the franchise's settings (`seededBy`). */
  marker: string;
  tz: string;
  /** Days of sales history before today (today is sold live as well). */
  historyDays: number;
  rngSeed: number;
  /** Deterministic id of a named row. */
  id: (key: string) => string;
  franchise: {
    id: string;
    name: string;
    slug: string;
    description: string;
    branding?: Record<string, unknown>;
  };
  /** Legal (registered) name, printed on invoices. */
  legalName: string;
  tradeName: string;
  pan: string;
  outlets: DemoOutlet[];
  /**
   * The owner: a seeded demo user (Trendz), or an existing account looked
   * up by email (the brand seed never creates it).
   */
  owner: { seeded: DemoUser } | { email: string };
  /** People with one role at every outlet (Trendz: the accountant). */
  chainUsers: Array<{ user: DemoUser; role: string }>;
  /** Area managers (franchise role) and the outlets they cover. */
  areaManagers: Array<{ user: DemoUser; area: string }>;
  outletTeam: (o: DemoOutlet) => OutletTeam;
  contact: (o: DemoOutlet, i: number) => { phone: string; email: string };
  categories: ReadonlyArray<{ id: string; name: string }>;
  styles: DemoStyle[];
  suppliers: Record<string, DemoSupplier>;
  buyers: readonly DemoBuyer[];
  customers: {
    perStore: number;
    first: readonly string[];
    last: readonly string[];
    /** A phone in a made-up test range, unique per outlet. */
    phone: (storeIdx: number, i: number) => string;
  };
  /** `outlet`: the RX-15 per-outlet copy; `brand`: a CAT-8 brand catalog. */
  catalog: 'outlet' | 'brand';
  features: (o: DemoOutlet) => string[];
  /** Stores that buy their own opening stock instead of a DC transfer. */
  directBuy: string[];
  laterTransfers: LaterTransfer[];
  /** The style of the open re-order PO, the direct GRN and B2B orders. */
  topUpStyle: string;
  directGrnStyle: string;
  b2bStyles: string[];
  billsPerDay: number;
  /** Stock depth: × the RX-15 buying and shelf quantities (default 1). */
  stockDepth?: number;
  /** The DC tops the stores up every n days (unset: never). */
  replenishEveryDays?: number;
  /** Footfall multiplier of a day (`YYYY-MM-DD`, 0 = Sunday). */
  dayFactor: (day: string, weekday: number) => number;
  /** The order discount scheme used on some bills. */
  scheme: { code: string; reason: string };
  /** The brand seed's ERP extras (bills, payments, vouchers, …). */
  extras: boolean;
}

export const outletIdOf = (spec: DemoSpec, key: string) =>
  spec.id(`outlet:${key}`);
export const outletSlugOf = (spec: DemoSpec, key: string) =>
  `${spec.prefix}-${key}`;
export const userIdOf = (spec: DemoSpec, u: DemoUser) =>
  spec.id(`user:${u.key}`);

/** Every seeded (never pre-existing) person of the spec. */
export function seededUsers(spec: DemoSpec): DemoUser[] {
  const out: DemoUser[] = [];
  if ('seeded' in spec.owner) out.push(spec.owner.seeded);
  out.push(...spec.chainUsers.map((c) => c.user));
  out.push(...spec.areaManagers.map((a) => a.user));
  for (const o of spec.outlets) {
    const t = spec.outletTeam(o);
    out.push(t.manager, ...t.cashiers, ...t.accountants);
  }
  return out;
}

/** Variants a style generates (its size × colour matrix). */
export const styleVariantCount = (st: DemoStyle) =>
  (st.sizes?.length ?? 1) * st.colours.length;

/** The generator axes of a style (size × colour, or colour only). */
export function axesOf(st: DemoStyle) {
  return [
    ...(st.sizes ? [{ key: 'size', label: 'Size', values: st.sizes }] : []),
    { key: 'colour', label: 'Colour', values: st.colours },
  ];
}
