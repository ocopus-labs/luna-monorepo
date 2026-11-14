// CH-6: the app order (AG-02) and the tax on every line: the rates in force
// (offline: at capture), each line's own rate and code, the MRP ceiling
// (TAX-2) and the rate rules of the sale's date (TAX-1).
import {
  assertLineWithinMrp,
  lineMrpSnapshot,
  pricedLineMrp,
  withTaxRules,
} from '@ocopus/domain';
import {
  resolveAggregatorOrder,
  type AggregatorOrder,
} from '../order-aggregator';
import { asHttpOrderItemErrors } from '../order-modifier-validation';
import type { PricedLine } from '../order-line-pricing';
import type { TaxInputsRow } from '../order-sync-pricing';
import type { OrderItem } from '../interfaces';
import type {
  CreateBasis,
  CreateContext,
  CreateOrderDeps,
  CreateOutlet,
  CreatePlace,
  CreateRates,
  CreateRequest,
  CreateTaxResolution,
} from '../interfaces/order-create.interface';
import { assertAppOrderNew } from './create-replay';
import { saleTimeOf } from './create-request';
import type { TaxContext } from '@ocopus/domain';

/**
 * AG-02: an app (Swiggy/Zomato) order: the channel must be on, the app id
 * is one order per business and channel, and the tax treatment is derived
 * here (s.9(5): no output GST), never taken from the body.
 */
export async function resolveAppOrder(
  req: CreateRequest,
  place: CreatePlace,
  ctx: CreateContext,
  deps: CreateOrderDeps,
): Promise<AggregatorOrder | null> {
  const app = resolveAggregatorOrder(place.dto, ctx.outlet?.settings);
  await assertAppOrderNew(req.businessId, app, deps);
  return app;
}

/** Offline: the tax inputs in force at capture when they changed since. */
const captureSettings = (
  atCapture: TaxInputsRow | null,
  outlet: CreateOutlet,
): unknown =>
  atCapture
    ? { taxRate: atCapture.taxRate, serviceCharge: atCapture.serviceCharge }
    : outlet?.settings;

type LineTax = ReturnType<CreateTaxResolution['rateFor']>;

function stampLineTax(item: OrderItem, info: LineTax): void {
  item.taxRate = info.taxRate;
  if (info.taxCode) item.taxCode = info.taxCode;
  if (info.taxInclusive !== undefined) item.taxInclusive = info.taxInclusive;
}

interface MrpCheck {
  item: OrderItem;
  lineIndex: number;
  priced: PricedLine;
  info: LineTax;
  /** Captured offline (`CreateRequest.lenient`). */
  lenient: boolean;
}

/**
 * TAX-2: a line sold at the tag never above its MRP. A sale already taken
 * offline is not refused at sync (the money was taken). CH-6b: a command
 * captured online through the outbox is an online sale: its lines are
 * checked like any till's (it was gated on `offline`, not `lenient`).
 */
function assertWithinMrp(c: MrpCheck): void {
  if (c.lenient) return;
  const { item } = c;
  asHttpOrderItemErrors(() =>
    assertLineWithinMrp(
      {
        menuItemId: item.menuItemId,
        name: item.name,
        unitPrice: item.quantity > 0 ? item.totalPrice / item.quantity : 0,
        lineIndex: c.lineIndex,
      },
      // CAT-9: the variant's own MRP, else the item's.
      pricedLineMrp(c.priced),
      c.info.taxInclusive,
    ),
  );
}

/**
 * Each line keeps its own tax rate / code, so later re-prices rebuild the
 * per-line breakdown (and the CGST/SGST/IGST split).
 */
function stampLines(b: CreateBasis, tax: CreateTaxResolution): void {
  for (const [lineIndex, item] of b.start.items.entries()) {
    const info = tax.rateFor(item.menuItemId);
    stampLineTax(item, info);
    // CQ-16: the MRP as sold, for the bill's MRP and "You saved" lines.
    const mrp = lineMrpSnapshot(pricedLineMrp(b.lines.priced[lineIndex]));
    if (mrp !== undefined) item.mrp = mrp;
    assertWithinMrp({
      item,
      lineIndex,
      priced: b.lines.priced[lineIndex],
      info,
      lenient: b.req.lenient,
    });
  }
}

export async function taxCreateLines(
  b: CreateBasis,
  deps: CreateOrderDeps,
): Promise<{ rates: CreateRates; taxContext: TaxContext }> {
  const { req, ctx } = b;
  const atCapture = await deps.taxAtCapture(req.businessId, req.offline);
  const rates = deps.appOrderRates(
    deps.pricingSettings(captureSettings(atCapture, ctx.outlet)),
    b.app,
  );
  const tax = await deps.resolveTax(
    req.businessId,
    b.place.dto.customerId,
    rates.taxRate,
    b.lines.menu.items,
    b.app?.taxRegime,
    atCapture,
    ctx.outlet,
  );
  stampLines(b, tax);
  // TAX-1: the rate rules in force when the sale happened: a trusted
  // offline capture, else now. Stamped on the context so every re-price of
  // this order reads the same rule set and date.
  const taxContext = withTaxRules(tax.context, saleTimeOf(req, deps));
  return { rates, taxContext };
}
