import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  STARTER_LIBRARY_VERSION,
  starterEntry,
  starterStyleCode,
  starterTranslations,
  type StarterAxis,
  type StarterEntry,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import type { CreateMenuItemDto, StarterLibraryPickDto } from './dto';
import type { TemplateVariants } from './config/menu-templates';
import { MenuService } from './menu.service';

export interface StarterLibraryResult {
  version: number;
  categoriesCreated: number;
  itemsCreated: number;
  needsPrice: number;
  skipped: number;
  variantsCreated: number;
}

type NewItem = Omit<CreateMenuItemDto, 'categoryId'>;

interface Group {
  entry: StarterEntry;
  items: NewItem[];
}

/** The variant generator's axis labels (stored on the item, shown on its page). */
const AXIS_LABELS: Record<StarterAxis['key'], string> = {
  size: 'Size',
  waist: 'Waist',
  colour: 'Colour',
};

/**
 * RX-71 (K6): add items from the starter library (`@ocopus/domain`
 * `STARTER_LIBRARY`) through the catalog's own bulk create
 * (`MenuService.createInOneWrite`, one catalog write, audited per row), then
 * the apparel sizes through the RX-13 generator, as the retail templates do.
 *
 * Money path: the HSN/SAC and GST rate of every created item come from the
 * library by id, never from the request. A picked price is the shop's own
 * selling price (validated like any item's); no price creates the item at
 * ₹0 and hidden, the "needs a price" state (`catalogItemNeedsPrice`), so it
 * can't be sold until priced. Items whose name the catalog already has are
 * skipped, so picking the same pack twice adds nothing twice.
 */
@Injectable()
export class MenuStarterLibraryService {
  private readonly logger = new Logger(MenuStarterLibraryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly menu: MenuService,
  ) {}

  async add(
    businessId: string,
    userId: string,
    picks: readonly StarterLibraryPickDto[],
  ): Promise<StarterLibraryResult> {
    const entries = resolvePicks(picks);
    await this.assertIndianGst(businessId);

    // Names the catalog already has (and the same name picked from two
    // packs: diapers at the chemist and the grocer) are skipped inside the
    // catalog write, so a retried request adds nothing twice.
    const { categories, items, skipped } = await this.menu.createInOneWrite(
      businessId,
      userId,
      [...groupByCategory(entries).values()].map((g) => ({
        category: {
          name: g.entry.category.name,
          translations: starterTranslations(g.entry.category),
        },
        items: g.items,
      })),
      { reuseByName: true, skipExistingItemNames: true },
    );

    const made = new Set(items.map((i) => i.name));
    const variantsCreated = await this.menu.seedTemplateVariants(
      businessId,
      userId,
      entries.flatMap(({ entry }) => {
        const variants = variantsOf(entry);
        return variants && made.has(entry.item.name)
          ? [{ name: entry.item.name, variants }]
          : [];
      }),
      items,
    );

    const needsPrice = items.filter((i) => !(Number(i.price) > 0)).length;
    this.logger.log(
      `Starter library v${STARTER_LIBRARY_VERSION} for business ${businessId}: ${items.length} items (${needsPrice} need a price), ${categories.length} categories, ${variantsCreated} variants, ${skipped} skipped`,
    );
    return {
      version: STARTER_LIBRARY_VERSION,
      categoriesCreated: categories.length,
      itemsCreated: items.length,
      needsPrice,
      skipped,
      variantsCreated,
    };
  }

  /**
   * The library is India GST data. Refused for a business that doesn't sell
   * in rupees, or whose tax is on under another regime (its rates would be
   * applied without the GST slab rules). Tax still off, as during
   * onboarding, is fine: the rates wait for GST to be turned on.
   */
  private async assertIndianGst(businessId: string): Promise<void> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { currency: true, settings: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    if (
      business.currency !== 'INR' ||
      taxOnUnderOtherRegime(business.settings)
    ) {
      throw new BadRequestException(
        'The starter library carries Indian HSN codes and GST rates, so it is only for businesses that sell in rupees under India GST.',
      );
    }
  }
}

/**
 * `settings.tax` turned on under a regime other than India GST (unset
 * fields read as the defaults: tax off, so false).
 */
export function taxOnUnderOtherRegime(settings: unknown): boolean {
  const tax =
    settings && typeof settings === 'object'
      ? (settings as { tax?: { enabled?: unknown; regime?: unknown } }).tax
      : undefined;
  return tax?.enabled === true && tax.regime !== 'gst_india';
}

interface Resolved {
  entry: StarterEntry;
  price: number;
}

/** Each pick's library entry, in order; an unknown or repeated id is refused. */
export function resolvePicks(
  picks: readonly StarterLibraryPickDto[],
): Resolved[] {
  const seen = new Set<string>();
  const unknown: string[] = [];
  const out: Resolved[] = [];
  for (const pick of picks) {
    if (seen.has(pick.id)) {
      throw new BadRequestException(`Item ${pick.id} is picked twice.`);
    }
    seen.add(pick.id);
    const entry = starterEntry(pick.id);
    if (!entry) unknown.push(pick.id);
    else out.push({ entry, price: pick.price ?? 0 });
  }
  if (unknown.length) {
    throw new BadRequestException(
      `Not in the starter library: ${unknown.join(', ')}`,
    );
  }
  return out;
}

/**
 * The create bodies grouped by library category, in pick order. Tax fields
 * are the library's; a price of zero or none creates the item hidden.
 */
export function groupByCategory(
  picks: readonly Resolved[],
): Map<string, Group> {
  const groups = new Map<string, Group>();
  for (const { entry, price } of picks) {
    const key = `${entry.pack.id}.${entry.category.key}`;
    let group = groups.get(key);
    if (!group) {
      group = { entry, items: [] };
      groups.set(key, group);
    }
    const { item } = entry;
    const priced = price > 0;
    group.items.push({
      name: item.name,
      translations: starterTranslations(item),
      price: priced ? price : 0,
      isAvailable: priced,
      taxCode: item.hsn,
      customTaxRate: item.gst,
      ...(item.axes && { styleCode: starterStyleCode(item) }),
      sortOrder: group.items.length,
    });
  }
  return groups;
}

/** An apparel item's sizes as the RX-13 generator takes them. */
export function variantsOf(entry: StarterEntry): TemplateVariants | null {
  const { item } = entry;
  if (!item.axes?.length) return null;
  return {
    styleCode: starterStyleCode(item),
    axes: item.axes.map((a) => ({
      key: a.key === 'waist' ? 'size' : a.key,
      label: AXIS_LABELS[a.key],
      values: [...a.values],
    })),
  };
}
