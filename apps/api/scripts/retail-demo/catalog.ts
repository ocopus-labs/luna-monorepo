/**
 * RX-15's per-outlet catalog: the warehouse's styles through the RX-13
 * generator (`MenuVariantGenerateService.generate`: size × colour, SKU
 * pattern, internal EAN-13, stock link), then every store gets a copy with
 * the same item and variant ids and codes (a tag scans everywhere), stock
 * linked by the generator's `linkStockInTx`. The brand seed uses the brand
 * catalog instead (`brand-catalog.ts`).
 */
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { loadInventoryFlags } from 'src/modules/inventory';
import { seedCatalogFromBlob } from '../../test/helpers/seed-catalog';
import { oid, variantsOf, type Ctx, type Svc, type Variant } from './context';
import { axesOf, type DemoOutlet, type DemoStyle } from './spec';

type Menu = Pick<
  Awaited<ReturnType<Svc['reader']['menu']>>,
  'categories' | 'items' | 'modifierGroups' | 'groups'
>;

const TX = { timeout: 120_000, maxWait: 10_000 } as const;

/** The blob the warehouse's catalog starts from (styles without variants). */
function baseMenu(ctx: Ctx, extra: DemoStyle[]) {
  return {
    categories: ctx.spec.categories.map((c, i) => ({
      id: c.id,
      name: c.name,
      requiresKitchen: false,
      isActive: true,
      sortOrder: i,
    })),
    items: [...ctx.spec.styles, ...extra].map((st) => ({
      id: st.id,
      categoryId: st.category,
      name: st.name,
      price: st.price,
      mrp: st.mrp,
      taxCode: st.hsn,
      customTaxRate: st.rate,
      styleCode: st.style,
      isAvailable: true,
    })),
    modifierGroups: [],
    groups: [],
  };
}

/** The generator input of a style (size × colour, SKU, EAN-13, stock link). */
export const generatorInput = (st: DemoStyle) => ({
  axes: axesOf(st),
  skuPattern: st.sizes ? '{style}-{colour}-{size}' : '{style}-{colour}',
  barcode: 'internal',
  styleCode: st.style,
  price: st.price,
  mrp: st.mrp,
});

export async function seedCatalog(
  ctx: Ctx,
  extra: DemoStyle[] = [],
): Promise<Variant[]> {
  const { prisma, svc } = ctx;
  const dc = oid(ctx, ctx.dc.key);
  const base = baseMenu(ctx, extra);
  const head = await seedCatalogFromBlob(prisma, dc, base);
  await recordMenuRevision(prisma, dc, head.revision, base);
  for (const st of [...ctx.spec.styles, ...extra]) {
    await svc.gen.generate(
      dc,
      st.id,
      { ...generatorInput(st), stockLink: true } as never,
      ctx.owner.id,
    );
  }
  const menu = await svc.reader.menu(dc);
  const blob: Menu = {
    categories: menu.categories,
    items: menu.items,
    modifierGroups: menu.modifierGroups ?? [],
    groups: menu.groups ?? [],
  };
  for (const o of ctx.stores) await copyCatalog(ctx, o, blob);
  return variantsOf(ctx.spec, menu.items);
}

/** Each store: the same catalog (ids, SKUs, EAN-13s), its own stock items. */
async function copyCatalog(ctx: Ctx, o: DemoOutlet, blob: Menu): Promise<void> {
  const { prisma } = ctx;
  const id = oid(ctx, o.key);
  const h = await seedCatalogFromBlob(prisma, id, blob);
  await recordMenuRevision(prisma, id, h.revision, blob);
  // Stock items in batches of styles (one transaction for 20k variants
  // outlasts any sane timeout), then one recompute.
  for (let i = 0; i < blob.items.length; i += 20) {
    await linkBatch(ctx, id, blob.items.slice(i, i + 20));
  }
  const flags = await loadInventoryFlags(prisma, id);
  await prisma.$transaction(
    (tx) =>
      ctx.svc.stock.recompute(
        tx,
        id,
        { all: true },
        flags.settings.lowPortionThreshold,
      ),
    TX,
  );
}

async function linkBatch(
  ctx: Ctx,
  businessId: string,
  items: Menu['items'],
): Promise<void> {
  const names = new Map<string, string>(
    ctx.spec.categories.map((c) => [c.id, c.name]),
  );
  await ctx.prisma.$transaction(async (tx) => {
    for (const item of items) {
      await ctx.svc.gen.linkStockInTx(
        tx,
        businessId,
        item,
        names.get(item.categoryId) ?? 'Retail',
        ctx.owner.id,
      );
    }
  }, TX);
}
