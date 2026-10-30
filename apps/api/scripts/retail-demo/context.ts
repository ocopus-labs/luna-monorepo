/**
 * What every seed step gets: the database, the spec, the real services
 * (wired by hand over one PrismaService, as the real-DB goldens do), the
 * time-shift plan and the ids the steps may touch.
 */
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { TransferService } from 'src/modules/inventory';
import {
  GoodsReceiptService,
  PurchaseOrderService,
  SupplierService,
} from 'src/modules/purchase-order';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { CustomerService } from 'src/modules/customer/customer.service';
import { CustomerConsentService } from 'src/modules/customer/customer-consent.service';
import { EinvoiceDeadlineService } from 'src/modules/tax/einvoice/einvoice-deadline.service';
import { goldenServices } from '../../test/helpers/golden-services';
import type { Rng } from './data';
import { dayKey, shiftWindow, type ShiftPlan } from './time-shift';
import {
  outletIdOf,
  userIdOf,
  type DemoOutlet,
  type DemoSpec,
  type DemoUser,
} from './spec';

/** An emitter that drops every event (no sockets, push or mail fan-out). */
export const quietEmitter = {
  emit: () => true,
  emitAsync: () => Promise.resolve([]),
} as never;

export function services(prisma: PrismaService) {
  const s = goldenServices(prisma);
  const suppliers = new SupplierService(prisma);
  return {
    ...s,
    gen: new MenuVariantGenerateService(
      prisma,
      new CatalogRepository(prisma),
      new CatalogReader(prisma),
      s.stock,
      quietEmitter,
    ),
    reader: new CatalogReader(prisma),
    suppliers,
    pos: new PurchaseOrderService(prisma, s.stock, quietEmitter, suppliers),
    grn: new GoodsReceiptService(prisma, s.stock, quietEmitter, suppliers),
    transfers: new TransferService(
      prisma,
      s.stock,
      quietEmitter,
      new PdfService(),
    ),
    returns: new ReturnsService(prisma, s.payments),
    customers: new CustomerService(prisma, new CustomerConsentService(prisma)),
    audit: new AuditLogService(prisma),
    einvoice: new EinvoiceDeadlineService(prisma, s.tax),
  };
}

export type Svc = ReturnType<typeof services>;

/** A catalog variant the history buys, moves and sells. */
export interface Variant {
  id: string;
  itemId: string;
  name: string;
  styleIdx: number;
  size?: string;
  colour: string;
  sku: string;
  price: number;
  mrp: number;
}

export interface Bill {
  orderId: string;
  lines: Array<{ id: string; variantId: string; qty: number }>;
  b2b: boolean;
  returned: boolean;
  customerId?: string;
  total: number;
}

/** A store while its history is sold. */
export interface StoreState {
  outlet: DemoOutlet;
  id: string;
  stock: Map<string, number>;
  /** The outlet's own tag price of a variant (a branch override). */
  prices: Map<string, number>;
  bills: Bill[];
  quota: unknown;
  customers: { retail: string[]; b2b: string[] };
}

export type CustomerMap = Map<string, { retail: string[]; b2b: string[] }>;

export interface OpeningPo {
  id: string;
  lines: Variant[];
  supplier: string;
  partial: boolean;
}

export interface SeedOptions {
  /** Delete the seed's tenants first, then seed. */
  reset?: boolean;
  /** Parallel outlets while selling (default 4). */
  concurrency?: number;
  /**
   * RX-41 load test: top each outlet's catalog up to this many variants
   * with filler styles (`loadStyles`); unset = the demo's ~350.
   */
  variants?: number;
  log?: (line: string) => void;
}

export interface SeedSummary {
  seeded: boolean;
  seconds: number;
  counts: Record<string, number>;
}

/** How a run is set up: who owns it, how people sign in, what it may touch. */
export interface SeedRun {
  spec: DemoSpec;
  owner: DemoUser & { id: string };
  /** A seeded person's password (null: no credential is written). */
  password: (u: DemoUser) => string | null;
  /** Re-checks the target database before any maintenance write. */
  guard: () => void;
  /** Extra steps (the brand's ERP extras), run around the history. */
  extras?: SeedExtras;
}

type Tenders = Array<Record<string, unknown>>;

/** Hooks the brand seed plugs in (`extras.ts`); Trendz has none. */
export interface SeedExtras {
  /** After the catalog, customers and opening stock; queues day hooks. */
  prepare: (
    ctx: Ctx,
    variants: Variant[],
    customers: CustomerMap,
  ) => Promise<void>;
  /** Inside each store's day, after its bills. */
  storeDay: (shop: Shop, daysAgo: number) => Promise<void>;
  /** After the books reconcile (e.g. closing a month). */
  finish: (ctx: Ctx) => Promise<void>;
  /** After each bill (points). */
  afterSale?: (shop: Shop, bill: Bill) => Promise<void>;
  /** Pay a B2B bill on account (the buyer's credit); null = by card. */
  b2bTender?: (
    shop: Shop,
    sale: { customerId: string; total: number },
  ) => Tenders | null;
}

export interface Ctx {
  prisma: PrismaService;
  spec: DemoSpec;
  run: SeedRun;
  svc: Svc;
  plan: ShiftPlan;
  now: Date;
  /** Every outlet id of the spec (the only tenants a step may touch). */
  ids: string[];
  stores: DemoOutlet[];
  dc: DemoOutlet;
  owner: DemoUser & { id: string };
  /** Re-checks the target database (before lifting an append-only guard). */
  guard: () => void;
  lap: (what: string) => void;
  /** Work to run at the start of a history day (days ago → steps). */
  dayHooks: Map<number, Array<() => Promise<void>>>;
  /** True while a scheme applies at the till: every bill is quoted. */
  quoteAll: boolean;
  /** Set by the steps for the ones after them. */
  supplierIds?: Record<string, string>;
  openingPos?: OpeningPo[];
  states?: StoreState[];
}

/** One store's day of selling: what every sales step works on. */
export interface Shop {
  ctx: Ctx;
  st: StoreState;
  variants: Variant[];
  r: Rng;
}

export const oid = (ctx: Ctx, key: string) => outletIdOf(ctx.spec, key);
export const uid = (ctx: Ctx, u: DemoUser) =>
  u.key === ctx.owner.key ? ctx.owner.id : userIdOf(ctx.spec, u);
export const outletOf = (ctx: Ctx, key: string) => {
  const o = ctx.spec.outlets.find((x) => x.key === key);
  if (!o) throw new Error(`seed: no outlet "${key}" in the spec`);
  return o;
};
export const actor = (ctx: Ctx, u: DemoUser, role: string) => ({
  userId: uid(ctx, u),
  name: u.name,
  role,
});
export const ownerActor = (ctx: Ctx) =>
  actor(ctx, ctx.owner, 'restaurant_owner');

/** Queue `fn` for the start of the history day `daysAgo`. */
export function onDay(ctx: Ctx, daysAgo: number, fn: () => Promise<void>) {
  const d = Math.max(1, Math.min(ctx.spec.historyDays, Math.round(daysAgo)));
  ctx.dayHooks.set(d, [...(ctx.dayHooks.get(d) ?? []), fn]);
}

/** The variants of `menu` items that are one of the spec's styles. */
export function variantsOf(
  spec: DemoSpec,
  items: Array<{
    id: string;
    name: string;
    price: number;
    mrp?: number | null;
    styleCode?: string | null;
    variants?: Array<{
      id: string;
      values: Record<string, string>;
      sku?: string | null;
      price?: number | null;
      mrp?: number | null;
    }>;
  }>,
): Variant[] {
  const out: Variant[] = [];
  for (const item of items) {
    const styleIdx = spec.styles.findIndex(
      (x) =>
        x.id === item.id || (!!item.styleCode && x.style === item.styleCode),
    );
    // Load styles (RX-41) stay out of the history: never bought or sold.
    if (styleIdx < 0) continue;
    for (const v of item.variants ?? []) {
      out.push({
        id: v.id,
        itemId: item.id,
        name: item.name,
        styleIdx,
        size: v.values.size,
        colour: v.values.colour,
        sku: v.sku ?? '',
        price: v.price ?? item.price,
        mrp: v.mrp ?? item.mrp ?? item.price,
      });
    }
  }
  return out;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) =>
    xs.slice(i * n, i * n + n),
  );

export async function pool<T>(
  items: T[],
  limit: number,
  fn: (t: T) => Promise<void>,
): Promise<void> {
  let i = 0;
  const run = async () => {
    while (i < items.length) {
      const t = items[i++];
      await fn(t);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

export const debug = (s: string) => {
  if (process.env.RETAIL_DEMO_DEBUG) console.log(`    ${s}`);
};

export const ctxDay = (ctx: Ctx, daysAgo: number) =>
  dayKey(daysAgo, ctx.now, ctx.spec.tz);

/** Run `fn` now, then move what it wrote to `target` (its start lands there). */
export async function atTime(
  ctx: Ctx,
  target: Date,
  fn: () => Promise<void>,
): Promise<void> {
  const from = new Date(Date.now() - 5);
  await fn();
  const to = new Date(Date.now() + 5);
  await shiftWindow(ctx, { from, to }, target.getTime() - from.getTime());
}

/** On-hand pieces per variant at an outlet (through its stock links). */
export async function stockByVariant(
  prisma: PrismaService,
  businessId: string,
): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ option_id: string; stock: string }[]>`
    SELECT r.option_id, i.stock_base::text AS stock
      FROM recipes r
      JOIN recipe_lines l ON l.recipe_id = r.id AND l.business_id = r.business_id
      JOIN inventory_items i ON i.id = l.inventory_item_id
     WHERE r.business_id = ${businessId} AND r.owner_type = 'catalog_option'`;
  return new Map(rows.map((x) => [x.option_id, Number(x.stock)]));
}
