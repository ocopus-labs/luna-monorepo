/**
 * The brand seed's catalog through the CAT-8 brand catalog (foundations
 * plan §3.2–3.5), as HQ builds one: the franchise's brand menu, its
 * categories and styles (`BrandCatalogService`), each style's size × colour
 * matrix through the brand generator (RX-39: SKUs, internal EAN-13s, `f:`
 * codes), a ±15 % price band, publish (RX-40: every outlet's revision bumps
 * and each brand variant gets its stock item + 1 pc recipe there), then a
 * few branch overrides inside the band (an end-of-season markdown at one
 * store). Services are wired by hand over the seed's PrismaService, as
 * `test/catalog-brand-variants.e2e-spec.ts` does.
 */
import { AuditLogService } from 'src/lib/common';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
} from 'src/modules/catalog';
import { CatalogOverrideService } from 'src/modules/catalog/catalog-override.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { MenuVariantGenerateService } from 'src/modules/menu/menu-variant-generate.service';
import { FranchiseService } from 'src/modules/franchise/franchise.service';
import { BrandCatalogService } from 'src/modules/franchise/brand-catalog.service';
import { BrandPublishService } from 'src/modules/franchise/brand-publish.service';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  oid,
  quietEmitter,
  round2,
  variantsOf,
  type Ctx,
  type Variant,
} from './context';
import { generatorInput } from './catalog';

/** The catalog repositories and the outlet menu services over them. */
function catalogWiring(prisma: PrismaService) {
  const repo = new CatalogRepository(prisma);
  const brandRepo = new BrandCatalogRepository(prisma, repo);
  const reader = new CatalogReader(prisma);
  const audit = new AuditLogService(prisma);
  const stock = new StockAvailabilityService(prisma);
  const noLegacyRecipes = {
    saveLegacyIngredients: () => Promise.resolve(undefined),
    deleteForMenuItem: () => Promise.resolve(undefined),
    deleteForOptions: () => Promise.resolve(undefined),
  } as never;
  return {
    repo,
    brandRepo,
    reader,
    audit,
    stock,
    menu: new MenuService(
      prisma,
      {} as never,
      noLegacyRecipes,
      audit,
      quietEmitter,
      repo,
      reader,
      brandRepo,
    ),
    variants: new MenuVariantService(
      repo,
      reader,
      audit,
      quietEmitter,
      brandRepo,
      prisma,
    ),
    generator: new MenuVariantGenerateService(
      prisma,
      repo,
      reader,
      stock,
      quietEmitter,
      brandRepo,
    ),
  };
}

export function brandWiring(prisma: PrismaService) {
  const c = catalogWiring(prisma);
  const franchises = new FranchiseService(
    prisma,
    {} as never,
    {
      checkMultiLocationAccess: () => Promise.resolve({ allowed: true }),
    } as never,
    {} as never,
    undefined,
    quietEmitter,
    c.repo,
  );
  return {
    reader: c.reader,
    franchises,
    brand: new BrandCatalogService(
      franchises,
      c.brandRepo,
      c.menu,
      quietEmitter,
      prisma,
      c.repo,
      undefined,
      c.stock,
      c.variants,
      c.generator,
    ),
    publish: new BrandPublishService(
      franchises,
      prisma,
      c.brandRepo,
      c.repo,
      c.stock,
      quietEmitter,
    ),
    overrides: new CatalogOverrideService(
      prisma,
      c.brandRepo,
      quietEmitter,
      c.audit,
    ),
  };
}

/** Allowed either side of the brand price at a branch (`band` policy). */
const PRICE_BAND_PCT = 15;
/** Styles a store marks down for the end of the season, and by how much. */
const MARKDOWN = {
  store: 'koregaon-park',
  styles: ['nv-bomber', 'nv-hoodie'],
  pct: 10,
};

type Wiring = ReturnType<typeof brandWiring>;

/** The brand menu: a ±15 % band, the categories, each style's matrix. */
async function brandStyles(ctx: Ctx, w: Wiring): Promise<void> {
  const fid = ctx.spec.franchise.id;
  const by = ctx.owner.id;
  await w.brand.create(fid, 'INR', by);
  const policy = { pricePolicy: 'band', priceBandPct: PRICE_BAND_PCT };
  await w.brand.setPolicy(fid, policy as never, by);
  const categoryIds = new Map<string, string>();
  for (const c of ctx.spec.categories) {
    const row = await w.brand.createCategory(fid, { name: c.name }, by);
    categoryIds.set(c.id, row.id);
  }
  for (const st of ctx.spec.styles) {
    const item = await w.brand.createItem(
      fid,
      {
        name: st.name,
        price: st.price,
        mrp: st.mrp,
        categoryId: categoryIds.get(st.category),
        taxCode: st.hsn,
        customTaxRate: st.rate,
      } as never,
      by,
    );
    await w.brand.generateVariants(
      fid,
      item.id,
      generatorInput(st) as never,
      by,
    );
  }
}

export async function seedBrandCatalog(ctx: Ctx): Promise<Variant[]> {
  const w = brandWiring(ctx.prisma);
  await brandStyles(ctx, w);
  const published = await w.publish.publish(
    ctx.spec.franchise.id,
    ctx.owner.id,
  );
  const skipped = published.outlets.filter((o) => o.status === 'skipped');
  if (skipped.length) {
    const why = skipped.map((o) => o.reason).join(', ');
    throw new Error(
      `brand publish skipped ${skipped.length} outlet(s): ${why}`,
    );
  }
  const menu = await w.reader.menu(oid(ctx, ctx.dc.key));
  const variants = variantsOf(ctx.spec, menu.items);
  await markdown(ctx, w, variants);
  return variants;
}

/** RX-39 branch overrides: one store's end-of-season price, in the band. */
async function markdown(
  ctx: Ctx,
  w: Wiring,
  variants: Variant[],
): Promise<void> {
  if (!ctx.spec.outlets.some((o) => o.key === MARKDOWN.store)) return;
  const store = oid(ctx, MARKDOWN.store);
  const member = { id: 'seed', role: 'restaurant_owner', permissions: [] };
  for (const v of variants) {
    if (!MARKDOWN.styles.includes(ctx.spec.styles[v.styleIdx].id)) continue;
    const price =
      Math.round(round2(v.price * (1 - MARKDOWN.pct / 100)) / 10) * 10 - 1;
    await w.overrides.set(
      store,
      'variant',
      v.id,
      { price },
      member,
      ctx.owner.id,
    );
  }
}
