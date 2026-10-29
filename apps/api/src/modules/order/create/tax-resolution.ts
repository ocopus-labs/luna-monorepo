// CH-10: the tax context for a business right now (OrderService.resolveTax,
// unchanged), in steps: the settings in force, the place of supply, the
// regime context, then the per-line rate lookup.
import type { BusinessId } from '@ocopus/domain';
import type { Logger } from '@nestjs/common';
import {
  lineTaxInfo,
  type OrderTaxRegime,
  type TaxContext,
} from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma';
import {
  resolvePlaceOfSupply,
  resolveTaxSettings,
  type TaxService,
} from 'src/modules/tax';
import type { CreateTaxResolution } from '../interfaces/order-create.interface';
import { plainCustomerGstin } from '../order-customer-gstin';
import type { TaxInputsRow } from '../order-sync-pricing';

/** A menu item's own tax terms. */
export interface TaxMenuItem {
  id: string;
  taxCode?: string;
  customTaxRate?: number;
}

/**
 * The restaurant row when the caller already read it (perf PR 2): its tax
 * settings and type come from it instead of two more reads.
 */
export interface TaxOutletRow {
  settings?: unknown;
  currency?: string | null;
  address?: unknown;
  type?: string | null;
}

/**
 * `resolveTax`'s arguments, in their old order: business, customer, flat
 * rate, the menu the lines were priced from, AG-02's order treatment
 * (`ecom_9_5` = no output GST; default `regular`), OFF-03a's tax inputs at
 * capture (null = current) and the outlet row already read.
 */
export type ResolveTaxArgs = [
  businessId: BusinessId,
  customerId: string | null | undefined,
  flatRate: number,
  menuItems: ReadonlyArray<TaxMenuItem>,
  orderTaxRegime?: OrderTaxRegime,
  atCapture?: TaxInputsRow | null,
  outlet?: TaxOutletRow | null,
];

/** What the tax resolution needs from OrderService. */
export interface TaxResolutionDeps {
  prisma: PrismaService;
  taxService: Pick<TaxService, 'getSettings'>;
  logger: Pick<Logger, 'warn'>;
}

/** The inputs, by name. */
interface TaxQuery {
  businessId: BusinessId;
  customerId: string | null | undefined;
  menuItems: ReadonlyArray<TaxMenuItem>;
  atCapture: TaxInputsRow | null;
  outlet?: TaxOutletRow | null;
}

/** The regime part of a resolution (absent under a flat rate). */
interface RegimeTax {
  context: TaxContext;
  regimeDefaultRate: number;
  priceInclusion: Record<string, boolean> | null;
  menuTax: Map<string, TaxMenuItem>;
}

/** The flat rate: no regime context, no default rate, no exceptions. */
function flatTax(): RegimeTax {
  return {
    context: { mode: 'flat' },
    regimeDefaultRate: 0,
    priceInclusion: null,
    menuTax: new Map(),
  };
}

function settingsAtCapture(atCapture: TaxInputsRow) {
  return resolveTaxSettings({
    settings: { tax: atCapture.tax, currency: atCapture.settingsCurrency },
    currency:
      typeof atCapture.currency === 'string' ? atCapture.currency : null,
    address: { country: atCapture.country },
  });
}

/** The capture-time inputs, else the outlet row read, else a fresh read. */
function taxSettingsFor(deps: TaxResolutionDeps, q: TaxQuery) {
  if (q.atCapture) return settingsAtCapture(q.atCapture);
  if (q.outlet) return resolveTaxSettings(q.outlet);
  return deps.taxService.getSettings(q.businessId);
}

function knownType(row: { type?: unknown } | null | undefined) {
  return row && typeof row.type === 'string' ? { type: row.type } : null;
}

/** The business type (place of supply), without a read when already known. */
function businessTypeFor(deps: TaxResolutionDeps, q: TaxQuery) {
  const known = knownType(q.atCapture) ?? knownType(q.outlet);
  if (known) return known;
  return deps.prisma.business.findUnique({
    where: { id: q.businessId },
    select: { type: true },
  });
}

function customerTaxId(deps: TaxResolutionDeps, q: TaxQuery) {
  if (!q.customerId) return null;
  return deps.prisma.customer.findFirst({
    where: { id: q.customerId, businessId: q.businessId },
    select: { taxId: true },
  });
}

type ResolvedSettings = Awaited<ReturnType<typeof taxSettingsFor>>;

/**
 * Resolve place of supply. For service businesses this is always the
 * business's own state; for goods businesses (retail/wholesale) an
 * out-of-state registered buyer makes the supply inter-state (IGST).
 */
async function regimeTax(
  deps: TaxResolutionDeps,
  q: TaxQuery,
  settings: ResolvedSettings,
  menuTax: Map<string, TaxMenuItem>,
): Promise<RegimeTax> {
  const [restaurant, customer] = await Promise.all([
    businessTypeFor(deps, q),
    customerTaxId(deps, q),
  ]);
  const context: TaxContext = {
    mode: 'regime',
    regime: settings.regime,
    regionCode: settings.regionCode,
    placeOfSupply: resolvePlaceOfSupply({
      businessRegionCode: settings.regionCode,
      businessType: restaurant?.type,
      customerGstin: plainCustomerGstin(customer?.taxId),
    }),
  };
  // TAX-2: tax-inclusive prices, stamped on the order's context.
  if (settings.pricesIncludeTax === true) context.pricesIncludeTax = true;
  return {
    context,
    regimeDefaultRate: settings.defaultTaxRate,
    priceInclusion: settings.itemPriceInclusion ?? null,
    menuTax,
  };
}

/**
 * The regime's context, or the flat rate (also when reading tax fails; the
 * lines' own tax codes are kept once tax is known to be on, as before).
 */
async function businessTax(
  deps: TaxResolutionDeps,
  q: TaxQuery,
): Promise<RegimeTax> {
  const result = flatTax();
  try {
    const settings = await taxSettingsFor(deps, q);
    if (settings.enabled) {
      result.menuTax = new Map(q.menuItems.map((mi) => [mi.id, mi]));
      return await regimeTax(deps, q, settings, result.menuTax);
    }
  } catch (err) {
    deps.logger.warn(`Tax calculation skipped: ${err}`);
  }
  return result;
}

/**
 * The tax context for a business right now, and how to rate a line under
 * it: the item's own rate under a tax regime (customTaxRate, else the
 * regime default), or the business's flat `settings.taxRate`.
 *
 * `menuItems` is the menu the lines were priced from. The tax codes and
 * own rates are read from it; the old raw read treated the menu blob as an
 * array of categories, threw, and silently dropped every regime business
 * to the flat rate.
 */
export async function resolveTaxContext(
  deps: TaxResolutionDeps,
  args: ResolveTaxArgs,
): Promise<CreateTaxResolution> {
  const [businessId, customerId, flatRate, menuItems] = args;
  const [, , , , orderTaxRegime = 'regular', atCapture = null, outlet] = args;
  const q = { businessId, customerId, menuItems, atCapture, outlet };
  const tax = await businessTax(deps, q);
  const { regimeDefaultRate, priceInclusion, menuTax } = tax;
  // s.9(5): the operator pays the GST, whatever the business's own regime
  // or flat rate is; every line is rated 0 and every re-price keeps it.
  const context: TaxContext =
    orderTaxRegime === 'ecom_9_5'
      ? { ...tax.context, orderTaxRegime: 'ecom_9_5' }
      : tax.context;
  return {
    context,
    regimeDefaultRate,
    rateFor: (menuItemId: string) =>
      lineTaxInfo(context, menuTax.get(menuItemId), {
        regimeDefaultRate,
        flatRate,
        priceInclusion,
      }),
    priceInclusion,
  };
}
