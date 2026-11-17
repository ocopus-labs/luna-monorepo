/**
 * The device's local projection of its offline commands (OFF-03b,
 * offline-write-brief §3.8): a pure reducer `applyCommand(state, command,
 * ctx)` that builds `orders_local` rows in the server's order DTO shape, so
 * the POS, the KDS and the print code read one shape whether a row came from
 * the server or from commands still in the outbox.
 *
 * It prices with the server's own code (`priceSubmittedLines`, `lineTaxInfo`,
 * `priceOrder`, moved here by OFF-03a), from the menu revision the device
 * holds. The result is an **estimate**: the server re-prices every command
 * at sync (§4.1) and its answer replaces the local row. Nothing here is ever
 * sent as an amount the server trusts; the only figures a command carries
 * are `capturedUnitPrices` and `capturedTotal`, which the server compares
 * against its own price book and flags when they differ.
 *
 * Shared by the device and (LAN-01) the hub. Pure: no I/O, no clock, no
 * randomness; ids come in on the commands.
 */

import { lineFoodMark } from './order-line-food';
import {
  OFFLINE_ITEM_STATUS_RANK,
  OFFLINE_ORDER_STATUS_RANK,
  type OfflineCommand,
  type OfflineCommandFields,
  type OfflineCommandKind,
  type OfflineFlag,
} from './offline-commands';
import { partialVoidProblem, splitLineForVoid, withSplitLine } from './order-line-split';
import {
  closeOutcome,
  closesOnSettle,
  isKitchenLine,
  latestKotRound,
  resolveReadyToServe,
} from './order-flow';
import { orderFlowOf, orderUsesKitchen, settlesAtCreate } from './orders';
import {
  carryPriceInclusion,
  linePriceInclusion,
  lineTaxInfo,
  priceOrder,
  pricingPromotionRules,
  toPricingLines,
  type ItemPriceInclusion,
  type PricedOrder,
  type PricingDiscount,
  type TaxContext,
} from './pricing-order-pricing';
import {
  priceSubmittedLines,
  type PricingMenu,
  type PricedVariant,
  type PricingMenuItem,
  type SubmittedLine,
} from './pricing-order-line-pricing';
import type { ResolvedModifiers } from './pricing-order-modifier-validation';
import {
  lineDiscountAmount,
  linePromotedAmount,
  normalizeLineDiscount,
  type AppliedLineDiscount,
} from './pricing-line-discount';
import type { TaxRulesStamp } from './pricing-tax-rules';
import {
  activePromotions,
  promotionSnapshot,
  withLinePromotions,
  PROMOTION_KINDS,
  type AppliedPromotion,
  type LinePromotion,
  type PromotionRule,
  type ScheduledPromotionRule,
} from './pricing-promotions';

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A line of a local order: the subset of the server's `items[]` the screens read. */
export interface LocalOrderItem {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  /** The menu price per unit at the revision the device priced from. */
  basePrice: number;
  /** Menu price of the chosen options, per unit. */
  modifierUnitPrice?: number;
  totalPrice: number;
  modifiers?: ResolvedModifiers;
  /** `pending | preparing | ready | served | cancelled`. */
  status: string;
  readyToServe?: boolean;
  /** CQ-20: the dish's veg mark as sold (`lineFoodMark`); absent = not marked. */
  isVegetarian?: boolean;
  taxRate?: number;
  taxCode?: string;
  /** TAX-2: the line's price includes its tax (absent = the order's context). */
  taxInclusive?: boolean;
  categoryId?: string;
  /** CAT-9: the variant sold (its price is `basePrice`). */
  variantId?: string;
  variant?: PricedVariant;
  /** ISO, stamped by `order.kot` (OFF-03a stamps the same on the server). */
  kotPrintedAt?: string;
  /** CQ-2: the KOT round the line went out in (stamped with `kotPrintedAt`, as on the server). */
  kotRound?: number;
  /** CQ-8: the line this cancelled part was split off (a partial void). */
  splitFrom?: string;
  /** RX-20: the line's discount (`totalPrice` stays the gross line). */
  lineDiscount?: AppliedLineDiscount;
  /** RX-20: who sold the line (user id), when not the order's salesperson. */
  soldBy?: string;
  /** RX-21: the scheme that took the most off the line. */
  promotionId?: string;
  /** RX-21: every scheme's share of the line (`totalPrice` stays gross). */
  promotions?: { id: string; name: string; amount: number }[];
}

/** The manual discount on a local order (one at a time, as online). */
export interface LocalDiscount {
  type: 'percentage' | 'fixed';
  value: number;
  reason?: string;
  code?: string;
  approvedBy?: string;
}

/**
 * An order as the device shows it: the server's order DTO fields the POS,
 * KDS and print code read, plus the offline references. No customer fields,
 * ever (§13.1): offline orders can't carry a customer, and a server copy is
 * reduced by {@link localOrderFromServer}.
 */
export interface LocalOrder {
  id: string;
  /** Server-assigned, null until the create synced. */
  orderNumber: string | null;
  dailyNumber: number | null;
  /** `A1-0042` (§7.1), printed on the KOT and the provisional bill. */
  localRef?: string;
  /** `A12`, what the guest hears. */
  callLabel?: string;
  /**
   * OFF-05a: the guest tracking token minted with an offline create; the
   * provisional bill prints the tracking link with it.
   */
  trackingToken?: string;
  orderType: string;
  tableId?: string | null;
  tableNumber?: string | null;
  /** RX-20: the order's salesperson (a team member's user id). */
  salesStaffId?: string | null;
  status: string;
  priority?: string;
  items: LocalOrderItem[];
  pricing: PricedOrder;
  discountsApplied: LocalDiscount[];
  paymentStatus: string;
  balanceDue: number;
  /** Money recorded against the order (server: the held total). */
  amountPaid: number;
  /**
   * Ids of the payments `amountPaid` counts, so a payment folded onto a server
   * copy that already holds it is never counted twice (a lost sync response).
   */
  paymentIds: string[];
  /**
   * False for a server copy that didn't list its payments (a change-feed row:
   * the device projection drops `payments`): `paymentIds` is then unknown.
   */
  paymentIdsKnown: boolean;
  /** ISO capture time of the create (or the server's createdAt). */
  createdAt: string;
  /** ISO time of the last command applied (or the server's updatedAt). */
  updatedAt: string;
  /** The device that created it offline, if any. */
  offlineDeviceId?: string | null;
  /** Server review flags (§4.8); empty for a purely local row. */
  offlineFlags: OfflineFlag[];
  /** Ids of the local commands folded into this row. */
  localCommands: string[];
  /** Where the base of this row came from. */
  source: 'local' | 'server';
  /** LAN-02: a merge under the hub folded this order into that one (it is cancelled). */
  mergedIntoOrderId?: string;
  /**
   * LAN-02: which offline command created the order and added each line
   * (command ids). The hub serves it with every order it applied, so a till
   * acting on another till's order cites those commands in `dependsOn`: if
   * the hub is lost and the tills reach the cloud on their own, the server
   * defers the command until the order (or the line) exists instead of
   * refusing it. Absent for orders the cloud made.
   */
  origin?: LocalOrderOrigin;
}

/** {@link LocalOrder.origin}. */
export interface LocalOrderOrigin {
  /** The `order.create` command. */
  create?: string;
  /** Line id → the command that added it (create or round). */
  lines: Record<string, string>;
  /**
   * `order.merge` commands that folded another order into this one: money
   * and status taken on the merged order wait for them at the server, so a
   * payment never lands on the target before the source's lines do.
   */
  merges?: string[];
}

/** Everything the reducer needs to price like the server does. */
export interface ReducerContext {
  /** The menu the device holds (the cached POS menu). */
  menu: PricingMenu & {
    revision: number;
    categories?: ReadonlyArray<{ id: string; requiresKitchen?: boolean | null }>;
  };
  /** The tax context the server would use for a till order (no customer). */
  tax: TaxContext;
  /**
   * `defaultTaxRate` of the regime, the business's flat `taxRate` and
   * (TAX-2) its per-item tax-inclusive exceptions.
   */
  taxDefaults: {
    regimeDefaultRate: number;
    flatRate: number;
    priceInclusion?: ItemPriceInclusion | null;
  };
  /** `businessPricingSettings(settings).serviceChargeRate`. */
  serviceChargeRate?: number;
  /**
   * RX-21: the business's schemes with their windows (the pricing kit); a
   * new order applies the ones running at its capture.
   */
  promotions?: readonly ScheduledPromotionRule[];
  /** RX-21: the business's UTC offset (minutes) the windows are read in. */
  promotionUtcOffsetMinutes?: number;
  /**
   * CQ-23 (PD-14): the business runs a kitchen screen (the pricing kit's
   * `kitchenDisplay`). False: a paid takeaway closes as it is paid, as the
   * server closes it. Absent (a kit from an older server) = there is one:
   * the order waits for the kitchen, never closed early.
   */
  kitchenDisplay?: boolean;
}

/** The projection: orders by id. */
export type OfflineOrdersState = Readonly<Record<string, LocalOrder>>;

/** Commands that act on an existing order (they carry `payload.orderId`). */
export const ORDER_SCOPED_KINDS: readonly OfflineCommandKind[] = [
  'order.addItems',
  'order.kot',
  'order.voidItem',
  'order.discount',
  'order.status',
  'kds.itemStatus',
  'payment.record',
  'order.transfer',
  'order.merge',
];

/** The order a command is about, or null (an `audit.event` without one). */
export function commandOrderId(
  command: Pick<OfflineCommand, 'kind' | 'payload'>,
): string | null {
  if (command.kind === 'order.create') {
    const offline = command.payload.offline as OfflineCommandFields | undefined;
    return typeof offline?.orderId === 'string' ? offline.orderId.toLowerCase() : null;
  }
  const id = command.payload.orderId;
  return typeof id === 'string' ? id.toLowerCase() : null;
}

/** Line ids a create or round adds (client-minted, W2). */
export function commandLineIds(command: Pick<OfflineCommand, 'kind' | 'payload'>): string[] {
  if (command.kind !== 'order.create' && command.kind !== 'order.addItems') return [];
  const offline = command.payload.offline as OfflineCommandFields | undefined;
  return Array.isArray(offline?.lineIds) ? offline.lineIds.map((l) => l.toLowerCase()) : [];
}

const isClosed = (status: string) => status === 'completed' || status === 'cancelled';

/** True when the order has been settled or closed for the guest. */
export function localOrderClosed(order: Pick<LocalOrder, 'status'>): boolean {
  return isClosed(order.status);
}

// ── Pricing ─────────────────────────────────────────────────────────────

/**
 * The discount in force: the last manual one, else what the order's pricing
 * carries (a coupon or a discount applied online keeps its type and value, so
 * a percentage stays a percentage when lines change).
 */
function discountOf(order: Pick<LocalOrder, 'discountsApplied' | 'pricing'>): PricingDiscount | undefined {
  const d = order.discountsApplied[order.discountsApplied.length - 1];
  if (d) return { type: d.type, value: d.value };
  const p = order.pricing;
  if (p?.discountType && typeof p.discountValue === 'number') {
    return { type: p.discountType, value: p.discountValue };
  }
  return undefined;
}

/**
 * Re-price an order from its live lines, as the server's re-price does: the
 * discount in force, loyalty points already redeemed, the service-charge
 * rate and delivery fee the order was priced with (the business's current
 * rate only for an order the device created), its own tax context.
 */
function reprice(order: LocalOrder, ctx: ReducerContext, candidates?: readonly PromotionRule[]): LocalOrder {
  const live = order.items.filter((i) => i.status !== 'cancelled');
  const discount = discountOf(order);
  const prior = order.pricing;
  const serviceChargeRate =
    order.source === 'server' ? prior?.serviceChargeRate : (ctx.serviceChargeRate ?? prior?.serviceChargeRate);
  const pricing = priceOrder({
    lines: toPricingLines(live),
    ...(discount && { discount }),
    ...(prior?.pointsDiscount ? { pointsValue: prior.pointsDiscount } : {}),
    ...(serviceChargeRate != null && { serviceChargeRate }),
    // QA P0-4: an order the device created takes the service charge by its
    // type (dine-in only), as the server prices it; a server order keeps
    // what it was priced with.
    ...(order.source !== 'server' && { orderType: order.orderType }),
    ...(prior && 'deliveryFee' in prior && typeof prior.deliveryFee === 'number'
      ? { deliveryFee: prior.deliveryFee }
      : {}),
    // CX5: a taxed delivery fee stays taxed, as the server's re-price does.
    ...(prior?.deliveryFeeTaxed === true && { deliveryFeeTaxed: true }),
    // TAX-1: an order the device made reads the rate rules in force at its
    // capture; a server order reads its own stamp (`taxContext.taxRules`,
    // kept by `localOrderFromServer`), and one priced before TAX-1 (no stamp)
    // stays without rules, as on the server.
    ...(order.source !== 'server' && { supplyAt: order.createdAt }),
    // RX-21: a new order the schemes running at its capture; afterwards the
    // ones it applied, as the server's re-price.
    ...((candidates ?? pricingPromotionRules(prior)).length
      ? { promotions: candidates ?? pricingPromotionRules(prior) }
      : {}),
    tax: prior?.taxContext ?? ctx.tax,
  });
  // RX-21: each line's stored discount amount on what its schemes left.
  const items = withLinePromotions(order.items, pricing.promotionLines).map((i) =>
    i.lineDiscount
      ? { ...i, lineDiscount: { ...i.lineDiscount, amount: lineDiscountAmount(linePromotedAmount(i), i.lineDiscount) } }
      : i,
  );
  return settle({ ...order, items, pricing });
}

/** Balance and payment status from the total and what was paid. */
function settle(order: LocalOrder): LocalOrder {
  const total = order.pricing.total;
  const paid = round2(order.amountPaid);
  const balanceDue = round2(Math.max(0, total - paid));
  const paymentStatus =
    total <= 0 ? 'paid' : balanceDue <= 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
  return { ...order, balanceDue, paymentStatus };
}

/**
 * Price submitted lines into order items. Offline captures sell what the
 * kitchen may already have made: an item 86'd since the menu was cached is
 * still priced (the server sells it and flags `sold_while_unavailable`), and
 * the submitted `basePrice` is ignored (on the sync path the server, not the
 * client, chooses the price source: §4.1).
 */
export function priceLocalLines(
  lines: ReadonlyArray<SubmittedLine>,
  lineIds: ReadonlyArray<string>,
  ctx: ReducerContext,
  /**
   * ORD-1: the order's type. A type with no kitchen (`counter`, `service`)
   * makes every line ready to serve, as the server stamps it. Absent = each
   * line by its menu setting, as before.
   */
  orderType?: string | null,
): LocalOrderItem[] {
  const kitchen = orderUsesKitchen(orderType);
  const priced = priceSubmittedLines(
    ctx.menu,
    lines.map(({ basePrice: _ignored, ...rest }) => rest),
    { allowUnavailable: true },
  );
  return priced.map((p, i) => {
    const menuItem = p.menuItem as PricingMenuItem & {
      taxCode?: string;
      customTaxRate?: number;
    };
    const category = menuItem.categoryId
      ? ctx.menu.categories?.find((c) => c.id === menuItem.categoryId)
      : undefined;
    const ready = !kitchen || resolveReadyToServe(menuItem, category);
    const tax = lineTaxInfo(ctx.tax, menuItem, ctx.taxDefaults);
    return {
      id: (lineIds[i] ?? '').toLowerCase(),
      menuItemId: menuItem.id,
      name: p.name,
      quantity: p.quantity,
      basePrice: p.basePrice,
      ...(p.modifierUnitPrice > 0 && { modifierUnitPrice: p.modifierUnitPrice }),
      totalPrice: p.totalPrice,
      ...(p.modifiers && { modifiers: p.modifiers }),
      status: ready ? 'ready' : 'pending',
      ...(ready && { readyToServe: true }),
      ...lineFoodMark(menuItem),
      taxRate: tax.taxRate,
      ...(tax.taxCode && { taxCode: tax.taxCode }),
      ...(tax.taxInclusive !== undefined && { taxInclusive: tax.taxInclusive }),
      ...(menuItem.categoryId && { categoryId: menuItem.categoryId }),
      ...(p.variant && { variantId: p.variant.id, variant: p.variant }),
      ...(p.lineDiscount && { lineDiscount: p.lineDiscount }),
      ...(p.soldBy && { soldBy: p.soldBy }),
    };
  });
}

/** The unit price (item + options) of each priced line, for `capturedUnitPrices`. */
export function capturedUnitPrices(items: ReadonlyArray<LocalOrderItem>): number[] {
  return items.map((i) => round2(i.basePrice + (i.modifierUnitPrice ?? 0)));
}

// ── The reducer ─────────────────────────────────────────────────────────

type Payload = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function createOrder(cmd: OfflineCommand, ctx: ReducerContext): LocalOrder | null {
  const p = cmd.payload as Payload;
  const offline = (p.offline ?? {}) as OfflineCommandFields;
  const orderId = offline.orderId?.toLowerCase();
  if (!orderId || !Array.isArray(p.items)) return null;
  const orderType = str(p.orderType) ?? 'dine_in';
  const items = priceLocalLines(p.items as SubmittedLine[], offline.lineIds ?? [], ctx, orderType);
  const discount = p.discount as LocalDiscount | undefined;
  const base: LocalOrder = {
    id: orderId,
    orderNumber: null,
    dailyNumber: null,
    ...(offline.localRef && { localRef: offline.localRef }),
    ...(offline.callLabel && { callLabel: offline.callLabel }),
    ...(offline.trackingToken && { trackingToken: offline.trackingToken }),
    orderType,
    tableId: str(p.tableId) ?? null,
    tableNumber: str(p.tableNumber) ?? null,
    ...(str(p.salesStaffId) && { salesStaffId: str(p.salesStaffId) }),
    status: 'active',
    ...(str(p.priority) && { priority: str(p.priority) }),
    items,
    pricing: priceOrder({ lines: [], tax: ctx.tax }),
    discountsApplied: discount
      ? [
          {
            type: discount.type,
            value: num(discount.value),
            ...(discount.reason && { reason: discount.reason }),
            ...(cmd.approval && { approvedBy: cmd.approval.approverUserId }),
          },
        ]
      : [],
    paymentStatus: 'pending',
    balanceDue: 0,
    amountPaid: 0,
    paymentIds: [],
    paymentIdsKnown: true,
    createdAt: cmd.capturedAt,
    updatedAt: cmd.capturedAt,
    offlineDeviceId: cmd.grantId === 'online' ? null : cmd.deviceId,
    offlineFlags: [],
    localCommands: [],
    source: 'local',
    origin: {
      create: cmd.id,
      lines: Object.fromEntries(items.filter((i) => i.id).map((i) => [i.id, cmd.id])),
    },
  };
  // RX-21: the schemes running when the sale was captured (business time).
  const running = activePromotions(ctx.promotions, cmd.capturedAt, ctx.promotionUtcOffsetMinutes ?? 0);
  return instantSale(reprice(base, ctx, running), cmd);
}

/**
 * ORD-3: an `order.create` carrying `settle: { payments }` on a `direct`-flow
 * type (counter) is an instant sale: the payments land with the create and,
 * the bill paid, the order closes, as the server applies it in one
 * transaction. Each payment counts once, by its client-minted id
 * (`offline.paymentIds`), so a server copy that already holds it never
 * counts it twice. Offline money is never refused for the balance (OFF-03a).
 * A kitchen-flow type with `settle` is left as a plain create: the server
 * refuses it.
 */
function instantSale(order: LocalOrder, cmd: OfflineCommand): LocalOrder {
  const p = cmd.payload as Payload;
  const settleRaw = p.settle as { payments?: unknown } | undefined;
  if (!settleRaw || !Array.isArray(settleRaw.payments) || !settlesAtCreate(order.orderType)) {
    return order;
  }
  const offline = (p.offline ?? {}) as OfflineCommandFields;
  let next = order;
  settleRaw.payments.forEach((raw, i) => {
    const amount = num((raw as Payload | null)?.amount);
    if (amount <= 0) return;
    const id = offline.paymentIds?.[i]?.toLowerCase() ?? `${cmd.id}:${i}`;
    if (next.paymentIds.includes(id)) return;
    next = settle({
      ...next,
      amountPaid: round2(next.amountPaid + amount),
      paymentIds: [...next.paymentIds, id],
    });
  });
  if (!closesOnSettle({ ...next, paidAfterKitchenDone: true })) return next;
  // A close serves what was ready (every line of a no-kitchen order), as the server's.
  return {
    ...next,
    status: 'completed',
    items: next.items.map((i) => (i.status === 'ready' ? { ...i, status: 'served' } : i)),
  };
}

/**
 * TAX-2: a line added to an open order is tax-inclusive or not by the
 * order's own (stamped) context, never the kit's current setting, as the
 * server's add-items (`linePriceInclusion`).
 */
function withOrderInclusion(item: LocalOrderItem, order: LocalOrder, ctx: ReducerContext): LocalOrderItem {
  const context = order.pricing?.taxContext ?? ctx.tax;
  const inclusive = linePriceInclusion(context, item.menuItemId, ctx.taxDefaults.priceInclusion);
  if (inclusive === item.taxInclusive) return item;
  const { taxInclusive: _drop, ...rest } = item;
  return inclusive === undefined ? rest : { ...rest, taxInclusive: inclusive };
}

function addItems(order: LocalOrder, cmd: OfflineCommand, ctx: ReducerContext): LocalOrder {
  if (isClosed(order.status)) return order; // the server rejects a round on a closed order
  const p = cmd.payload as Payload;
  if (!Array.isArray(p.items)) return order;
  const offline = (p.offline ?? {}) as OfflineCommandFields;
  const known = new Set(order.items.map((i) => i.id));
  // RX-20: line discounts and salespeople are taken when the sale is rung
  // up (`order.create`); a round never carries them (the server drops them
  // from a synced round, as here).
  const fresh = priceLocalLines(
    (p.items as SubmittedLine[]).map(({ discount: _d, soldBy: _s, ...rest }) => rest),
    offline.lineIds ?? [],
    ctx,
    order.orderType,
  )
    .filter((i) => i.id && !known.has(i.id))
    .map((i) => withOrderInclusion(i, order, ctx));
  const items = [...order.items, ...fresh];
  // As the server's `statusAfterAddingItems` (QA P1-10): a kitchen line on a
  // `ready`/`serving` order sends it back to the kitchen.
  let status = order.status;
  if ((status === 'ready' || status === 'serving') && fresh.some(isKitchenLine)) {
    status = items.some((i) => isKitchenLine(i) && i.status !== 'pending') ? 'preparing' : 'active';
  }
  return reprice({ ...order, status, items, origin: withLines(order.origin, fresh, cmd.id) }, ctx);
}

/** Record which command added these lines (LAN-02 `origin`). */
export function withLines(
  origin: LocalOrderOrigin | undefined,
  lines: ReadonlyArray<{ id: string }>,
  commandId: string,
): LocalOrderOrigin {
  const next: LocalOrderOrigin = {
    ...(origin?.create && { create: origin.create }),
    lines: { ...origin?.lines },
    ...(origin?.merges?.length && { merges: [...origin.merges] }),
  };
  for (const l of lines) if (l.id) next.lines[l.id] = commandId;
  return next;
}

/** A server line's KOT stamp (OFF-03a) and its round (CQ-2), when it has them. */
function kotStampFrom(i: Record<string, unknown>): Pick<LocalOrderItem, 'kotPrintedAt' | 'kotRound'> {
  const kotPrintedAt = str(i.kotPrintedAt);
  if (!kotPrintedAt) return {};
  return typeof i.kotRound === 'number' ? { kotPrintedAt, kotRound: i.kotRound } : { kotPrintedAt };
}

function kot(order: LocalOrder, cmd: OfflineCommand): LocalOrder {
  const p = cmd.payload as Payload;
  if (p.reprint === true) return order;
  const at = str(p.printedAt) ?? cmd.capturedAt;
  const only = Array.isArray(p.lineIds)
    ? new Set((p.lineIds as string[]).map((l) => l.toLowerCase()))
    : null;
  // CQ-2: the lines this print first sends are the next round (server parity).
  const kotRound = latestKotRound(order.items) + 1;
  return {
    ...order,
    items: order.items.map((i) =>
      i.kotPrintedAt || i.status === 'cancelled' || i.readyToServe
        ? i
        : only && !only.has(i.id)
          ? i
          : { ...i, kotPrintedAt: at, kotRound },
    ),
  };
}

/**
 * CQ-8: `quantity` (1 to the line's quantity − 1) voids part of the line, as
 * the server's `cancelItem`: the line keeps its id at the rest and a new line
 * (`cancelledLineId`, minted by the device so the server makes the same one)
 * carries the cancelled units. Absent, or the whole quantity = the whole line.
 * Returns null for a whole-line void, the lines unchanged for one the server
 * refuses (no part id, or past the line).
 */
function partialVoid(order: LocalOrder, target: LocalOrderItem, p: Payload): LocalOrderItem[] | null {
  const quantity = typeof p.quantity === 'number' ? p.quantity : undefined;
  if (quantity === undefined || quantity === target.quantity) return null;
  const partId = str(p.cancelledLineId)?.toLowerCase();
  if (!partId || partialVoidProblem(target.quantity, quantity)) return order.items;
  const { kept, part } = splitLineForVoid(target, quantity, partId);
  return withSplitLine(order.items, kept, { ...part, status: 'cancelled' });
}

/**
 * The line a void acts on, or null when it changes nothing: already
 * cancelled (the server answers `replayed`), a partial void whose cancelled
 * part is already there, a served or unknown line.
 */
function voidable(order: LocalOrder, itemId: string | undefined, partId: string | undefined): LocalOrderItem | null {
  if (partId && order.items.some((i) => i.id === partId)) return null;
  const target = order.items.find((i) => i.id === itemId);
  if (!target || target.status === 'cancelled' || target.status === 'served') return null;
  return target;
}

function voidItem(order: LocalOrder, cmd: OfflineCommand, ctx: ReducerContext): LocalOrder {
  const p = cmd.payload as Payload;
  const itemId = str(p.itemId)?.toLowerCase();
  const target = voidable(order, itemId, str(p.cancelledLineId)?.toLowerCase());
  if (!target) return order;
  const split = partialVoid(order, target, p);
  if (split === order.items) return order;
  const items = split ?? order.items.map((i) => (i.id === itemId ? { ...i, status: 'cancelled' } : i));
  return reprice({ ...order, items }, ctx);
}

function discount(order: LocalOrder, cmd: OfflineCommand, ctx: ReducerContext): LocalOrder {
  if (isClosed(order.status)) return order;
  const p = cmd.payload as Payload;
  const type = p.type === 'fixed' ? 'fixed' : p.type === 'percentage' ? 'percentage' : null;
  if (!type) return order;
  const d: LocalDiscount = {
    type,
    value: Math.max(0, num(p.value)),
    ...(str(p.reason) && { reason: str(p.reason) }),
    ...(str(p.code) && { code: str(p.code) }),
    ...(cmd.approval && { approvedBy: cmd.approval.approverUserId }),
  };
  return reprice({ ...order, discountsApplied: [d] }, ctx);
}

function orderStatus(order: LocalOrder, cmd: OfflineCommand): LocalOrder {
  const p = cmd.payload as Payload;
  let next = str(p.status);
  if (!next || OFFLINE_ORDER_STATUS_RANK[next] === undefined) return order;
  // Monotonic (§3.2): never back, and a closed order stays closed.
  if (isClosed(order.status)) return order;
  // ORD-1, as the server's transition table: a `direct` order (counter,
  // appointment checkout) never enters a kitchen state.
  const direct = orderFlowOf(order.orderType) === 'direct';
  if (direct && next !== 'active' && next !== 'completed' && next !== 'cancelled') return order;
  // QA P0-1, as the server: a close with money due is "kitchen done" (the
  // order stays open and payable) unless a manager closes it unpaid; a
  // kitchen-done request on a settled order closes it.
  if (next === 'completed') {
    const outcome = closeOutcome({
      status: order.status,
      balanceDue: order.balanceDue,
      closeUnpaid: p.closeUnpaid === true,
      orderType: order.orderType,
    });
    if (outcome === 'unpaid') return order;
    if (outcome === 'kitchen_done') next = 'serving';
  } else if (
    next === 'serving' &&
    closesOnSettle({ ...order, status: 'serving', paidAfterKitchenDone: false })
  ) {
    // Kitchen done on a settled order closes it, except a prepaid dine-in
    // order at a table: the party is still eating (it stays `serving`).
    next = 'completed';
  }
  const have = OFFLINE_ORDER_STATUS_RANK[order.status] ?? 0;
  if (next !== 'cancelled' && OFFLINE_ORDER_STATUS_RANK[next] <= have) return order;
  const kitchenDone = str(p.status) === 'serving' || next === 'serving';
  return {
    ...order,
    status: next,
    // Kitchen done serves every live line; a close serves only what was ready
    // (never a line the kitchen didn't make, QA P2-4).
    items:
      next === 'cancelled'
        ? order.items
        : order.items.map((i) =>
            i.status === 'cancelled' || i.status === 'served'
              ? i
              : kitchenDone || i.status === 'ready'
                ? { ...i, status: 'served' }
                : i,
          ),
  };
}

function itemStatus(order: LocalOrder, cmd: OfflineCommand, ctx: ReducerContext): LocalOrder {
  const p = cmd.payload as Payload;
  const next = str(p.status);
  if (!next || OFFLINE_ITEM_STATUS_RANK[next] === undefined || !Array.isArray(p.itemIds)) {
    return order;
  }
  if (isClosed(order.status)) return order;
  const ids = new Set((p.itemIds as string[]).map((i) => i.toLowerCase()));
  const moved: LocalOrder = {
    ...order,
    items: order.items.map((i) => {
      if (!ids.has(i.id) || i.status === 'cancelled') return i;
      // §4.6: max(server, command); a regression is a no-op.
      const have = OFFLINE_ITEM_STATUS_RANK[i.status] ?? 0;
      return OFFLINE_ITEM_STATUS_RANK[next] > have ? { ...i, status: next } : i;
    }),
  };
  // CQ-23 (PD-14), as the server's item move: the kitchen done with a paid
  // takeaway (every line ready or served) closes it.
  return closeIfSettled(moved, ctx, false);
}

/**
 * QA P0-1 / CQ-23: the order closes when `closesOnSettle` says so (paid AND
 * kitchen done, or no kitchen screen), as the server's settle-close. A close
 * serves only what was ready (never a line the kitchen didn't make, QA P2-4).
 */
function closeIfSettled(order: LocalOrder, ctx: ReducerContext, paidAfterKitchenDone: boolean): LocalOrder {
  const facts = {
    ...order,
    paidAfterKitchenDone,
    ...(ctx.kitchenDisplay !== undefined && { kitchenDisplay: ctx.kitchenDisplay }),
  };
  if (!closesOnSettle(facts)) return order;
  return {
    ...order,
    status: 'completed',
    items: order.items.map((i) => (i.status === 'ready' ? { ...i, status: 'served' } : i)),
  };
}

function payment(order: LocalOrder, cmd: OfflineCommand, ctx: ReducerContext): LocalOrder {
  const amount = num((cmd.payload as Payload).amount);
  if (amount <= 0) return order;
  const offline = ((cmd.payload as Payload).offline ?? {}) as OfflineCommandFields;
  const id = offline.paymentId?.toLowerCase() ?? cmd.id;
  // Already counted (a server copy that holds it): never twice.
  if (order.paymentIds.includes(id)) return order;
  // Offline cash is never refused for the balance (OFF-03a): it all counts.
  const settled = settle({
    ...order,
    amountPaid: round2(order.amountPaid + amount),
    paymentIds: [...order.paymentIds, id],
  });
  // QA P0-1: paying a kitchen-done order in full closes it: the money lands
  // now, after the kitchen was done. CQ-23: a paid takeaway closes once the
  // kitchen is done with it, or at once with no kitchen screen.
  return closeIfSettled(settled, ctx, true);
}


/**
 * LAN-02: move an order to another table (only under the hub, §10.4). The
 * server re-checks the table at replay; here only open orders move.
 */
function transfer(order: LocalOrder, cmd: OfflineCommand): LocalOrder {
  if (isClosed(order.status)) return order;
  const p = cmd.payload as Payload;
  const tableId = str(p.targetTableId);
  if (!tableId || tableId === order.tableId) return order;
  return { ...order, tableId, tableNumber: str(p.targetTableNumber) ?? null };
}

/**
 * LAN-02: fold `sourceOrderId` into this order (only under the hub). As the
 * server's `mergeOrders`: both open, the source unpaid, every source line
 * moves (ids kept), the target re-prices, the source is cancelled and points
 * at the target. Anything else is a no-op (the server refuses it at replay).
 */
function merge(
  state: OfflineOrdersState,
  target: LocalOrder,
  cmd: OfflineCommand,
  ctx: ReducerContext,
): OfflineOrdersState | null {
  const sourceId = str((cmd.payload as Payload).sourceOrderId)?.toLowerCase();
  const source = sourceId ? state[sourceId] : undefined;
  if (!source || source.id === target.id) return null;
  if (isClosed(target.status) || isClosed(source.status)) return null;
  if (source.amountPaid > 0.0051 || source.paymentIds.length > 0) return null;
  const known = new Set(target.items.map((i) => i.id));
  // TAX-2: a moved line keeps what its price meant (as the server's merge).
  const moved = carryPriceInclusion(
    source.items.filter((i) => !known.has(i.id)),
    source.pricing?.taxContext,
    target.pricing?.taxContext,
  );
  const origin: LocalOrderOrigin = {
    ...(target.origin?.create && { create: target.origin.create }),
    lines: { ...source.origin?.lines, ...target.origin?.lines },
    merges: [...(target.origin?.merges ?? []), cmd.id].slice(-16),
  };
  // RX-21: priced under both orders' schemes, the target's first (as the server's merge).
  const rules = [...pricingPromotionRules(target.pricing), ...pricingPromotionRules(source.pricing)].filter(
    (r, i, all) => all.findIndex((x) => x.id === r.id) === i,
  );
  const merged = reprice(
    { ...target, items: [...target.items, ...moved], origin },
    ctx,
    rules.length ? rules : undefined,
  );
  const cancelled: LocalOrder = {
    ...source,
    status: 'cancelled',
    balanceDue: 0,
    mergedIntoOrderId: target.id,
    updatedAt: cmd.capturedAt > source.updatedAt ? cmd.capturedAt : source.updatedAt,
    localCommands: source.localCommands.includes(cmd.id)
      ? source.localCommands
      : [...source.localCommands, cmd.id],
  };
  return { ...state, [source.id]: cancelled, [target.id]: merged };
}

/**
 * Apply one command to the projection. Unknown orders (a command on an order
 * this device never saw) and kinds without a local effect leave the state as
 * it was. Never throws for a command the device itself built; a malformed
 * one is ignored (the server is the judge).
 */
export function applyCommand(
  state: OfflineOrdersState,
  command: OfflineCommand,
  ctx: ReducerContext,
): OfflineOrdersState {
  const orderId = commandOrderId(command);
  if (!orderId) return state;
  // The same command twice (a rebase over a row that already folded it): no-op.
  if (state[orderId]?.localCommands.includes(command.id)) return state;
  let next: LocalOrder | null;
  let base: OfflineOrdersState = state;
  try {
    if (command.kind === 'order.create') {
      if (state[orderId]) return state; // the same create twice: no-op
      next = createOrder(command, ctx);
    } else {
      const order = state[orderId];
      if (!order) return state;
      switch (command.kind) {
        case 'order.addItems':
          next = addItems(order, command, ctx);
          break;
        case 'order.kot':
          next = kot(order, command);
          break;
        case 'order.voidItem':
          next = voidItem(order, command, ctx);
          break;
        case 'order.discount':
          next = discount(order, command, ctx);
          break;
        case 'order.status':
          next = orderStatus(order, command);
          break;
        case 'kds.itemStatus':
          next = itemStatus(order, command, ctx);
          break;
        case 'payment.record':
          next = payment(order, command, ctx);
          break;
        case 'order.transfer':
          next = transfer(order, command);
          break;
        case 'order.merge': {
          const after = merge(state, order, command, ctx);
          if (after) base = after;
          next = after ? after[orderId]! : order;
          break;
        }
        default:
          next = order;
      }
    }
  } catch {
    // A line the cached menu can't price (deleted since): leave the row; the
    // server prices it from its price book and answers.
    return state;
  }
  if (!next) return state;
  const stamped: LocalOrder = {
    ...next,
    updatedAt: command.capturedAt > next.updatedAt ? command.capturedAt : next.updatedAt,
    localCommands: next.localCommands.includes(command.id)
      ? next.localCommands
      : [...next.localCommands, command.id],
  };
  return { ...base, [orderId]: stamped };
}

/** Fold commands, in order, onto a state. */
export function applyCommands(
  state: OfflineOrdersState,
  commands: ReadonlyArray<OfflineCommand>,
  ctx: ReducerContext,
): OfflineOrdersState {
  return commands.reduce((s, c) => applyCommand(s, c, ctx), state);
}

// ── Allow-lists for server copies ───────────────────────────────────────

const pickOption = (v: unknown): { id: string; name: string; price: number } | null => {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return { id: String(o.id ?? ''), name: String(o.name ?? ''), price: num(o.price) };
};
const pickStrings = (v: unknown, max: number): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, max)) : undefined;

/** A line's options as the till needs them; `specialInstructions` capped (guest free text). */
/** RX-20: a server line's `lineDiscount` (`{ type, value, amount }`), or null. */
function pickLineDiscount(v: unknown): AppliedLineDiscount | null {
  if (!v || typeof v !== 'object') return null;
  const d = normalizeLineDiscount(v as { type?: unknown; value?: unknown });
  if (!d) return null;
  const amount = Number((v as { amount?: unknown }).amount);
  return { ...d, amount: Number.isFinite(amount) ? amount : 0 };
}

/** CAT-9: a server line's `variant` (`{ id, label, sku? }`), or null. */
function pickVariant(v: unknown): PricedVariant | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.label !== 'string') return null;
  return { id: r.id, label: r.label, ...(typeof r.sku === 'string' && { sku: r.sku }) };
}

function pickModifiers(v: unknown): ResolvedModifiers | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  const out: ResolvedModifiers = {};
  const size = pickOption(m.size);
  if (size) out.size = size;
  const spice = pickOption(m.spiceLevel);
  if (spice) out.spiceLevel = spice;
  if (Array.isArray(m.addOns)) {
    out.addOns = m.addOns.map(pickOption).filter((x): x is NonNullable<typeof x> => !!x);
  }
  const prep = pickStrings(m.preparation, 60);
  if (prep) out.preparation = prep;
  const removals = pickStrings(m.removals, 60);
  if (removals) out.removals = removals;
  if (typeof m.specialInstructions === 'string' && m.specialInstructions) {
    out.specialInstructions = m.specialInstructions.slice(0, 200);
  }
  return Object.keys(out).length ? out : null;
}

/** TAX-1: a well-formed `taxContext.taxRules` stamp, else null. */
function pickTaxRulesStamp(v: unknown): TaxRulesStamp | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  if (typeof s.set !== 'string' || !s.set || s.set.length > 40) return null;
  if (typeof s.version !== 'number' || !Number.isInteger(s.version)) return null;
  if (typeof s.supplyAt !== 'string' || !Number.isFinite(Date.parse(s.supplyAt))) return null;
  return { set: s.set, version: s.version, supplyAt: s.supplyAt };
}

/** RX-21: a server pricing's applied schemes, as rules + amounts, or null. */
function pickPromotions(v: unknown): AppliedPromotion[] | null {
  if (!Array.isArray(v)) return null;
  const out = v
    .filter(
      (r): r is Record<string, unknown> =>
        !!r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' &&
        (PROMOTION_KINDS as readonly string[]).includes(String((r as { kind?: unknown }).kind)),
    )
    .map((r) => ({
      ...promotionSnapshot({ ...(r as unknown as PromotionRule), name: String(r.name ?? '') }),
      amount: num(r.amount),
    }));
  return out.length ? out : null;
}

/** RX-21: a server pricing's per-line scheme shares, or null. */
function pickPromotionLines(v: unknown): Record<string, LinePromotion> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, LinePromotion> = {};
  for (const [lineId, raw] of Object.entries(v as Record<string, unknown>)) {
    const l = raw as Record<string, unknown> | null;
    if (!l || typeof l.promotionId !== 'string' || !Array.isArray(l.shares)) continue;
    out[lineId.toLowerCase()] = {
      promotionId: l.promotionId,
      amount: num(l.amount),
      shares: (l.shares as Record<string, unknown>[])
        .filter((x) => x && typeof x.id === 'string')
        .map((x) => ({ id: String(x.id), name: String(x.name ?? '').slice(0, 120), amount: num(x.amount) })),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** RX-21: a server line's scheme shares, or null. */
function pickLineShares(v: unknown): { id: string; name: string; amount: number }[] | null {
  if (!Array.isArray(v)) return null;
  const out = v
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof x.id === 'string')
    .map((x) => ({ id: String(x.id), name: String(x.name ?? '').slice(0, 120), amount: num(x.amount) }));
  return out.length ? out : null;
}

/** The pricing fields a re-price needs, nothing else (coupon terms, notes dropped). */
function pickPricing(v: unknown): PricedOrder | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  if (typeof p.total !== 'number') return null;
  const tc = (p.taxContext ?? {}) as Record<string, unknown>;
  const taxContext: TaxContext = {
    mode: tc.mode === 'regime' ? 'regime' : 'flat',
    ...(typeof tc.regime === 'string' && { regime: tc.regime as TaxContext['regime'] }),
    ...(typeof tc.regionCode === 'string' && { regionCode: tc.regionCode }),
    ...(typeof tc.placeOfSupply === 'string' && { placeOfSupply: tc.placeOfSupply }),
    ...(tc.orderTaxRegime === 'ecom_9_5' && { orderTaxRegime: 'ecom_9_5' as const }),
    // TAX-1: the order's rate-rule stamp, so an offline re-price of a server
    // order applies the same rules (and date) the server priced it with.
    ...(pickTaxRulesStamp(tc.taxRules) && { taxRules: pickTaxRulesStamp(tc.taxRules)! }),
  };
  return {
    subtotal: num(p.subtotal),
    ...((p.discountType === 'percentage' || p.discountType === 'fixed') && {
      discountType: p.discountType,
    }),
    ...(typeof p.discountValue === 'number' && { discountValue: p.discountValue }),
    discountAmount: num(p.discountAmount),
    ...(typeof p.pointsDiscount === 'number' && p.pointsDiscount > 0 && { pointsDiscount: p.pointsDiscount }),
    ...(typeof p.lineDiscountAmount === 'number' &&
      p.lineDiscountAmount > 0 && { lineDiscountAmount: p.lineDiscountAmount }),
    // RX-21: the schemes the order applied, so a re-price reapplies them.
    ...(typeof p.promotionAmount === 'number' &&
      p.promotionAmount > 0 && { promotionAmount: p.promotionAmount }),
    ...(pickPromotions(p.promotions) && { promotions: pickPromotions(p.promotions)! }),
    ...(pickPromotions(p.promotionRules) && {
      promotionRules: pickPromotions(p.promotionRules)!.map(({ amount: _a, ...rule }) => rule),
    }),
    ...(pickPromotionLines(p.promotionLines) && { promotionLines: pickPromotionLines(p.promotionLines)! }),
    serviceCharge: num(p.serviceCharge),
    ...(typeof p.serviceChargeRate === 'number' && { serviceChargeRate: p.serviceChargeRate }),
    taxRate: num(p.taxRate),
    taxAmount: num(p.taxAmount),
    ...(typeof p.deliveryFee === 'number' && p.deliveryFee > 0 && { deliveryFee: p.deliveryFee }),
    // CX5: GST on the delivery fee (plan §4.13), so a re-price keeps it.
    ...(p.deliveryFeeTaxed === true && { deliveryFeeTaxed: true as const }),
    ...(typeof p.deliveryFeeTax === 'number' && { deliveryFeeTax: p.deliveryFeeTax }),
    ...(typeof p.deliveryFeeTaxRate === 'number' && { deliveryFeeTaxRate: p.deliveryFeeTaxRate }),
    total: num(p.total),
    taxContext,
  } as PricedOrder;
}

// ── Server copies (rebase) ──────────────────────────────────────────────

/**
 * A server order (HTTP read, change feed `data`, socket payload) as a local
 * row: an allow-list of the fields above, so no customer or PII field
 * (`ORDER_PII_FIELDS`, the audit trail, payments) is ever copied.
 */
/** One server line as a local line: the fields the screens read, typed. */
function localItemFromServer(i: Record<string, unknown>): LocalOrderItem {
  return {
    id: String(i.id ?? '').toLowerCase(),
    menuItemId: String(i.menuItemId ?? ''),
    name: String(i.name ?? ''),
    quantity: num(i.quantity),
    basePrice: num(i.basePrice),
    ...(typeof i.modifierUnitPrice === 'number' && { modifierUnitPrice: i.modifierUnitPrice }),
    totalPrice: num(i.totalPrice),
    ...(pickModifiers(i.modifiers) ? { modifiers: pickModifiers(i.modifiers)! } : {}),
    status: str(i.status) ?? 'pending',
    ...(i.readyToServe === true && { readyToServe: true }),
    ...lineFoodMark(i),
    ...lineTaxFromServer(i),
    ...kotStampFrom(i),
    ...lineSaleFromServer(i),
  };
}

/** The line's tax and category as the server stamped them. */
function lineTaxFromServer(i: Record<string, unknown>): Partial<LocalOrderItem> {
  return {
    ...(typeof i.taxRate === 'number' && { taxRate: i.taxRate }),
    ...(str(i.taxCode) && { taxCode: str(i.taxCode) }),
    ...(typeof i.taxInclusive === 'boolean' && { taxInclusive: i.taxInclusive }),
    ...(str(i.categoryId) && { categoryId: str(i.categoryId) }),
  };
}

/** The variant, line discount, seller and schemes on the line. */
function lineSaleFromServer(i: Record<string, unknown>): Partial<LocalOrderItem> {
  return {
    ...(str(i.variantId) && { variantId: str(i.variantId) }),
    ...(pickVariant(i.variant) && { variant: pickVariant(i.variant)! }),
    ...(pickLineDiscount(i.lineDiscount) && { lineDiscount: pickLineDiscount(i.lineDiscount)! }),
    ...(str(i.soldBy) && { soldBy: str(i.soldBy) }),
    ...(str(i.promotionId) && { promotionId: str(i.promotionId) }),
    ...(pickLineShares(i.promotions) && { promotions: pickLineShares(i.promotions)! }),
  };
}

export function localOrderFromServer(raw: unknown): LocalOrder | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const id = str(o.id);
  if (!id) return null;
  const pricing = pickPricing(o.pricing);
  if (!pricing) return null;
  const items = Array.isArray(o.items) ? (o.items as Record<string, unknown>[]) : [];
  const total = Number(pricing.total) || 0;
  const balanceDue = Number(o.balanceDue ?? total) || 0;
  const discounts = Array.isArray(o.discountsApplied)
    ? (o.discountsApplied as Record<string, unknown>[])
    : [];
  return {
    id: id.toLowerCase(),
    orderNumber: str(o.orderNumber) ?? null,
    dailyNumber: typeof o.dailyNumber === 'number' ? o.dailyNumber : null,
    ...(str(o.offlineRef) && { localRef: str(o.offlineRef) }),
    ...(str(o.callLabel) && { callLabel: str(o.callLabel) }),
    orderType: str(o.orderType) ?? 'dine_in',
    tableId: str(o.tableId) ?? null,
    tableNumber: str(o.tableNumber) ?? null,
    ...(str(o.salesStaffId) && { salesStaffId: str(o.salesStaffId) }),
    status: str(o.status) ?? 'active',
    ...(str(o.priority) && { priority: str(o.priority) }),
    items: items.map(localItemFromServer),
    pricing,
    discountsApplied: discounts
      .filter((d) => d.type === 'percentage' || d.type === 'fixed')
      .map((d) => ({
        type: d.type as 'percentage' | 'fixed',
        value: num(d.value),
        ...(str(d.reason) && { reason: str(d.reason) }),
        ...(str(d.code) && { code: str(d.code) }),
        ...(str(d.approvedBy) && { approvedBy: str(d.approvedBy) }),
      })),
    paymentStatus: str(o.paymentStatus) ?? 'pending',
    balanceDue,
    amountPaid: round2(Math.max(0, total - balanceDue)),
    // Ids only (an HTTP read or socket payload lists payments; a feed row doesn't).
    paymentIds: Array.isArray(o.payments)
      ? (o.payments as Record<string, unknown>[])
          .map((pay) => (typeof pay?.id === 'string' ? pay.id.toLowerCase() : ''))
          .filter(Boolean)
      : [],
    paymentIdsKnown: Array.isArray(o.payments),
    createdAt: str(o.createdAt) ?? new Date(0).toISOString(),
    updatedAt: str(o.updatedAt) ?? new Date(0).toISOString(),
    offlineDeviceId: str(o.offlineDeviceId) ?? null,
    offlineFlags: Array.isArray(o.offlineFlags) ? (o.offlineFlags as OfflineFlag[]) : [],
    localCommands: [],
    source: 'server',
    ...(str(o.mergedIntoOrderId) && { mergedIntoOrderId: str(o.mergedIntoOrderId)!.toLowerCase() }),
    ...(pickOrigin(o.origin) && { origin: pickOrigin(o.origin)! }),
  };
}

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A server or hub copy's `origin`: command ids only (UUIDs), at most 400 lines. */
function pickOrigin(v: unknown): LocalOrderOrigin | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const create = typeof o.create === 'string' && UUID_LIKE.test(o.create) ? o.create.toLowerCase() : undefined;
  const lines: Record<string, string> = {};
  if (o.lines && typeof o.lines === 'object' && !Array.isArray(o.lines)) {
    for (const [line, cmd] of Object.entries(o.lines as Record<string, unknown>).slice(0, 400)) {
      if (UUID_LIKE.test(line) && typeof cmd === 'string' && UUID_LIKE.test(cmd)) {
        lines[line.toLowerCase()] = cmd.toLowerCase();
      }
    }
  }
  const merges = Array.isArray(o.merges)
    ? o.merges
        .filter((m): m is string => typeof m === 'string' && UUID_LIKE.test(m))
        .map((m) => m.toLowerCase())
        .slice(-16)
    : [];
  if (!create && Object.keys(lines).length === 0 && merges.length === 0) return null;
  return { ...(create && { create }), lines, ...(merges.length && { merges }) };
}

/**
 * Rebase (§3.8): the server copy replaces the local row, then the commands
 * still pending on the device are re-applied on top, in `seq` order.
 */
export function rebaseOrder(
  server: LocalOrder | null,
  pending: ReadonlyArray<OfflineCommand>,
  ctx: ReducerContext,
): LocalOrder | null {
  const orderId = server?.id ?? (pending[0] ? commandOrderId(pending[0]) : null);
  if (!orderId) return null;
  const start: OfflineOrdersState = server ? { [orderId]: server } : {};
  const sorted = [...pending].sort((a, b) => a.seq - b.seq);
  return applyCommands(start, sorted, ctx)[orderId] ?? null;
}
