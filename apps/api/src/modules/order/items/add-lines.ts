// CH-8: a round's new order lines: built from the priced lines (OFF-03a: the
// device's line ids), rated under the order's own tax context (TAX-2: its
// stamped price inclusion), and held under their MRP (CH-6b: unless the
// command was captured offline).
import {
  assertLineWithinMrp,
  lineMrpSnapshot,
  lineFoodMark,
  linePriceInclusion,
  pricedLineMrp,
} from '@ocopus/domain';
import { lineTranslations } from 'src/lib/menu/menu-name-translations';
import { v4 as uuidv4 } from 'uuid';
import { asHttpOrderItemErrors } from '../order-modifier-validation';
import type { OrderItem, OrderPricing } from '../interfaces';
import type {
  LockedOrder,
  OrderItemsDeps,
  PricedRound,
  Tx,
} from '../interfaces/order-items.interface';
import type { CreateTaxResolution } from '../interfaces/order-create.interface';
import type { PricedLine } from '../order-line-pricing';

/** The round's priced lines, on the order read under its lock. */
interface RoundOnOrder {
  round: PricedRound;
  existing: LockedOrder;
}

/** OFF-03a: a device line id already on the order is a conflict. */
export function assertNewLineIds(
  r: RoundOnOrder,
  deps: Pick<OrderItemsDeps, 'offlineIdConflict'>,
): void {
  const lineIds = r.round.input.offline?.fields.lineIds;
  const existingItems = r.existing.items as unknown as OrderItem[];
  const clash = lineIds?.some((id) => existingItems.some((i) => i.id === id));
  if (clash) throw deps.offlineIdConflict();
}

/** The priced line's variant and options, when it has them. */
const lineChoices = (line: PricedLine): Partial<OrderItem> => ({
  ...(line.variant && {
    variantId: line.variant.id,
    variant: line.variant,
  }),
  ...(line.modifiers && { modifiers: line.modifiers }),
});

/** A ready-to-serve line skips the kitchen: `ready` from the start. */
const kitchenStateOf = (
  readyToServe: boolean,
): Pick<OrderItem, 'status' | 'readyToServe'> =>
  readyToServe
    ? { status: 'ready', readyToServe: true }
    : { status: 'pending' };

/** OFF-03a: the device's own line id, else a new one. */
const lineIdAt = (round: PricedRound, lineIndex: number): string =>
  round.input.offline?.fields.lineIds?.[lineIndex] ?? uuidv4();

function newLine(
  r: RoundOnOrder,
  line: PricedLine,
  lineIndex: number,
  deps: Pick<OrderItemsDeps, 'readyToServeOf' | 'underChargedStamp'>,
): OrderItem {
  const { round, existing } = r;
  const readyToServe = deps.readyToServeOf(
    round.menu,
    line.menuItem,
    existing.orderType,
  );
  return {
    id: lineIdAt(round, lineIndex),
    menuItemId: line.menuItem.id,
    name: line.name,
    ...lineTranslations(line.menuItem),
    ...lineFoodMark(line.menuItem),
    quantity: line.quantity,
    basePrice: line.basePrice,
    totalPrice: line.totalPrice,
    ...lineChoices(line),
    ...kitchenStateOf(readyToServe),
    categoryId: line.menuItem.categoryId,
    ...(round.overridden.has(lineIndex) && { stockOverride: true }),
    ...deps.underChargedStamp(round.input.offline, lineIndex, line),
  };
}

export function buildRoundLines(
  r: RoundOnOrder,
  deps: Pick<OrderItemsDeps, 'readyToServeOf' | 'underChargedStamp'>,
): OrderItem[] {
  return r.round.priced.map((line, lineIndex) =>
    newLine(r, line, lineIndex, deps),
  );
}

/** The flat rate the tax resolution starts from (captured, else today's). */
async function flatTaxRate(
  tx: Tx,
  r: RoundOnOrder,
  deps: Pick<OrderItemsDeps, 'pricingSettings'>,
): Promise<number> {
  const { atCapture, input } = r.round;
  const settings = atCapture
    ? { taxRate: atCapture.taxRate, serviceCharge: atCapture.serviceCharge }
    : (
        await tx.business.findUnique({
          where: { id: input.actor.businessId },
          select: { settings: true },
        })
      )?.settings;
  return deps.pricingSettings(settings).taxRate;
}

/** A line's rate under the order's context (legacy: the blended rate). */
function rateLine(
  item: OrderItem,
  pricing: OrderPricing,
  tax: CreateTaxResolution,
): void {
  const taxContext = pricing.taxContext;
  const info =
    taxContext.mode === tax.context.mode
      ? tax.rateFor(item.menuItemId)
      : { taxRate: Number(pricing.taxRate) || 0 };
  item.taxRate = info.taxRate;
  if ('taxCode' in info && info.taxCode) item.taxCode = info.taxCode;
  // TAX-2: under the order's own (stamped) context, never today's setting:
  // an item costs the same on the whole bill.
  const inclusive = linePriceInclusion(
    taxContext,
    item.menuItemId,
    tax.priceInclusion,
  );
  if (inclusive !== undefined) item.taxInclusive = inclusive;
}

/** TAX-2: a line sold at the tag never above its MRP (CAT-9: the variant's). */
function assertWithinMrp(
  r: RoundOnOrder,
  newItems: OrderItem[],
  pricing: OrderPricing,
): void {
  const { priced } = r.round;
  newItems.forEach((item, lineIndex) =>
    asHttpOrderItemErrors(() =>
      assertLineWithinMrp(
        {
          menuItemId: item.menuItemId,
          name: item.name,
          unitPrice: item.quantity > 0 ? item.totalPrice / item.quantity : 0,
          lineIndex,
        },
        pricedLineMrp(priced[lineIndex]),
        item.taxInclusive ?? pricing.taxContext?.pricesIncludeTax === true,
      ),
    ),
  );
}

/**
 * New lines are rated under the order's own tax context (legacy orders
 * re-price at their blended rate regardless, and get no rate here).
 */
export async function rateRoundLines(
  tx: Tx,
  r: RoundOnOrder,
  newItems: OrderItem[],
  deps: OrderItemsDeps,
): Promise<void> {
  const { round, existing } = r;
  const pricing = existing.pricing as unknown as OrderPricing;
  if (!pricing.taxContext) return;
  const tax = await deps.resolveTax(
    round.input.actor.businessId,
    existing.customerId,
    await flatTaxRate(tx, r, deps),
    round.menu.items,
    pricing.taxContext.orderTaxRegime === 'ecom_9_5' ? 'ecom_9_5' : 'regular',
    round.atCapture,
  );
  for (const item of newItems) rateLine(item, pricing, tax);
  // CQ-16: the MRP as sold, for the bill's MRP and "You saved" lines.
  newItems.forEach((item, i) => {
    const mrp = lineMrpSnapshot(pricedLineMrp(round.priced[i]));
    if (mrp !== undefined) item.mrp = mrp;
  });
  // CH-6b: a command captured online is checked too (only a lenient one isn't).
  if (!round.lenient) assertWithinMrp(r, newItems, pricing);
}
