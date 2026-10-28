// CH-6: every line priced from the menu (order-line-pricing; offline from
// the cited price book), the till stock check, line discounts and the
// salespeople.
import type {
  CreateContext,
  CreateLines,
  CreateOrderDeps,
  CreateRequest,
} from '../interfaces/order-create.interface';
import type { MenuResponse } from 'src/modules/menu';
import type { PricedLine } from '../order-line-pricing';

/**
 * Prices, names, options, combos and modifier-group rules come from the
 * menu; nothing priced comes from the request. Offline: from the verified
 * price book revision the device cites, else today's menu, flagged
 * (offline-write-brief §4.1).
 */
function priceFromMenu(
  req: CreateRequest,
  deps: CreateOrderDeps,
): Promise<{ menu: MenuResponse; lines: PricedLine[] }> {
  return req.lenient
    ? deps.priceLinesSync(req.businessId, req.dto.items, req.offline)
    : deps.priceLines(
        req.businessId,
        req.dto.items,
        req.options?.allowUnavailableItems,
      );
}

/** Offline, the sale happened: every line is sold over an out state. */
const stockLinesOf = (req: CreateRequest) =>
  req.lenient
    ? req.dto.items.map((i) => ({ ...i, stockOverride: true }))
    : req.dto.items;

/**
 * An appointment checkout bills work already done: stock never gates it.
 * Offline, an out-of-stock line is sold over the out state (the ledger
 * records the oversell) and flagged (§4.2).
 */
async function checkStock(
  req: CreateRequest,
  ctx: CreateContext,
  priced: { menu: MenuResponse; lines: PricedLine[] },
  deps: CreateOrderDeps,
): Promise<Set<number>> {
  if (req.options?.allowUnavailableItems) return new Set<number>();
  return deps.checkTillStock(
    req.businessId,
    priced.lines,
    stockLinesOf(req),
    priced.menu.items,
    ctx.inventory,
  );
}

const soldOverStock = (req: CreateRequest, overridden: Set<number>) =>
  req.lenient && overridden.size > 0;

export async function priceCreateLines(
  req: CreateRequest,
  ctx: CreateContext,
  deps: CreateOrderDeps,
): Promise<CreateLines> {
  const fromMenu = await priceFromMenu(req, deps);
  const overridden = await checkStock(req, ctx, fromMenu, deps);
  if (soldOverStock(req, overridden)) req.offline?.flags.add('oversold');
  // RX-20: line discounts in range (against the server's line price) and
  // the salespeople on the team. Offline the sale was made: the domain
  // clamps a discount and an unknown salesperson is dropped.
  if (!req.lenient) deps.assertLineDiscounts(fromMenu.lines, req.dto.items);
  const sales = await deps.resolveSalespeople(
    req.businessId,
    req.dto,
    req.lenient,
  );
  return { menu: fromMenu.menu, priced: fromMenu.lines, overridden, sales };
}
