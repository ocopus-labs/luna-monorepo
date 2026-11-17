/**
 * What the outlet hub runs to apply tills' commands while it is authority
 * (LAN-02, offline-write-brief §10.4–§10.5).
 *
 * The hub is Rust, but it must project orders exactly as the tills and the
 * server do, so it doesn't re-implement the reducer: it embeds a small
 * JavaScript engine (QuickJS) and runs this module, bundled from the same
 * sources (`scripts/build-hub-runtime.mjs` →
 * `apps/desktop/src-tauri/src/hub/hub-runtime.js`, checked in; a test keeps it
 * fresh). Strings in, strings out: the engine boundary is JSON text.
 *
 * - `setContext(menu, kit)`: the menu (STAFF projection: no cost, no
 *   commission) and the pricing kit the hub fetched while online, as the
 *   reducer's {@link ReducerContext}.
 * - `signingInput(command)`: the exact text the till signed, so the hub
 *   checks each command's capture signature with the till's registered key.
 * - `involved(command)`: the replica orders a command reads.
 * - `apply(orders, command)`: `applyCommand` over those orders; the changed
 *   ones come back in the server's order DTO shape (what LAN clients read).
 * - `syncMenu(delta)` (RX-18, CAT-10b): folds a `GET …/menu/changes` answer
 *   into the menu last set (`foldMenuDelta`, the same decision client-core
 *   makes) and re-prices with it: `=` unchanged, `!<reason>` refetch the menu
 *   whole, else the new menu (STAFF projection) for the hub to store.
 *
 * Pure: no I/O, no clock, no randomness.
 */

import { canonicalJson } from './canonical';
import { foldMenuDelta, type DeltaMenu } from './catalog-delta';
import { menuForRole } from './read-layer';
import {
  offlineCommandShapeError,
  offlineCommandSigningInput,
  type OfflineCommand,
  type OfflineCommandFields,
} from './offline-commands';
import {
  applyCommand,
  commandOrderId,
  localOrderFromServer,
  type LocalOrder,
  type LocalOrderItem,
  type OfflineOrdersState,
  type ReducerContext,
  withLines,
} from './offline-reducer';
import { priceOrder, toPricingLines, type TaxContext } from './pricing-order-pricing';
import { PROMOTION_KINDS, type ScheduledPromotionRule } from './pricing-promotions';

/** The offline pricing kit's fields the reducer reads (`GET …/sync/pricing`). */
export interface ReducerPricingKit {
  tax?: {
    mode?: string;
    regime?: string | null;
    regionCode?: string | null;
    placeOfSupply?: string | null;
    /** TAX-2: the business prices tax-inclusive. */
    pricesIncludeTax?: boolean | null;
  } | null;
  regimeDefaultRate?: number | null;
  /** TAX-2: per-item tax-inclusive exceptions by menu item id. */
  priceInclusion?: Record<string, boolean> | null;
  flatRate?: number | null;
  serviceChargeRate?: number | null;
  /** RX-21: the business's schemes with their validity windows. */
  promotions?: ReadonlyArray<ScheduledPromotionRule> | null;
  /** RX-21: the business's UTC offset in minutes (windows are local time). */
  utcOffsetMinutes?: number | null;
  /** CQ-23 (PD-14): the business runs a kitchen screen (KDS on and on its plan). */
  kitchenDisplay?: boolean | null;
}

/** RX-21: the kit's schemes, well-formed ones only; null when there are none. */
function promotionsOf(raw: unknown): ScheduledPromotionRule[] | null {
  if (!Array.isArray(raw)) return null;
  const out = raw.filter(
    (r): r is ScheduledPromotionRule =>
      !!r &&
      typeof r === 'object' &&
      typeof (r as { id?: unknown }).id === 'string' &&
      typeof (r as { name?: unknown }).name === 'string' &&
      (PROMOTION_KINDS as readonly string[]).includes(String((r as { kind?: unknown }).kind)),
  );
  return out.length ? out : null;
}

const finite = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const FLAT: TaxContext = { mode: 'flat' };

/** TAX-2: the kit's per-item exceptions, booleans only; null when there are none. */
function priceInclusionOf(raw: unknown): Record<string, boolean> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'boolean') out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The reducer's context from a raw menu (`GET …/menu`) and the pricing kit.
 * No kit prices with no tax: an estimate below the bill, never trusted (the
 * server re-prices at sync). Null without a menu.
 */
export function reducerContextFrom(menuRaw: unknown, kit: ReducerPricingKit | null): ReducerContext | null {
  if (!menuRaw || typeof menuRaw !== 'object') return null;
  const m = menuRaw as Record<string, unknown>;
  if (!Array.isArray(m.items)) return null;
  const tax: TaxContext = kit?.tax
    ? {
        mode: kit.tax.mode === 'regime' ? 'regime' : 'flat',
        ...(kit.tax.regime && { regime: kit.tax.regime as TaxContext['regime'] }),
        ...(kit.tax.regionCode && { regionCode: kit.tax.regionCode }),
        ...(kit.tax.placeOfSupply && { placeOfSupply: kit.tax.placeOfSupply }),
        ...(kit.tax.mode === 'regime' && kit.tax.pricesIncludeTax === true && { pricesIncludeTax: true as const }),
      }
    : FLAT;
  return {
    menu: {
      revision: finite(m.revision),
      items: m.items as ReducerContext['menu']['items'],
      modifierGroups: (Array.isArray(m.modifierGroups) ? m.modifierGroups : null) as ReducerContext['menu']['modifierGroups'],
      categories: (Array.isArray(m.categories) ? m.categories : []) as ReducerContext['menu']['categories'],
    },
    tax,
    taxDefaults: {
      regimeDefaultRate: finite(kit?.regimeDefaultRate),
      flatRate: finite(kit?.flatRate),
      ...(priceInclusionOf(kit?.priceInclusion) && { priceInclusion: priceInclusionOf(kit?.priceInclusion)! }),
    },
    ...kitExtras(kit),
  };
}

/** The kit's optional parts the reducer reads: service charge, kitchen screen (CQ-23), schemes. */
function kitExtras(
  kit: ReducerPricingKit | null,
): Pick<ReducerContext, 'serviceChargeRate' | 'kitchenDisplay' | 'promotions' | 'promotionUtcOffsetMinutes'> {
  if (!kit) return {};
  const promotions = promotionsOf(kit.promotions);
  return {
    ...(typeof kit.serviceChargeRate === 'number' && { serviceChargeRate: kit.serviceChargeRate }),
    ...(typeof kit.kitchenDisplay === 'boolean' && { kitchenDisplay: kit.kitchenDisplay }),
    ...(promotions && { promotions, promotionUtcOffsetMinutes: finite(kit.utcOffsetMinutes) }),
  };
}

/** The menu as the hub keeps and serves it: what any STAFF member may read. */
export function hubMenuProjection(menuRaw: unknown): unknown {
  return menuForRole(menuRaw, 'staff');
}

/** Most command ids an order remembers on the hub (dedupe of re-applies). */
const MAX_HUB_COMMANDS = 400;

/**
 * A local order as the hub stores and serves it: the server's order DTO
 * shape (`localOrderFromServer` reads it back), the offline reference as
 * `offlineRef`, the payment ids as `payments` (so a till folding it in never
 * counts a payment twice) and the command ids already folded in.
 */
export function hubOrderDto(o: LocalOrder): Record<string, unknown> {
  const { localCommands, paymentIds, paymentIdsKnown: _known, localRef, ...rest } = o;
  return {
    ...rest,
    ...(localRef && { offlineRef: localRef }),
    payments: paymentIds.map((id) => ({ id })),
    hubCommands: localCommands.slice(-MAX_HUB_COMMANDS),
  };
}

/** A replica row's `data` (a server copy or a hub-made row) as a local order. */
export function localOrderFromHub(raw: unknown): LocalOrder | null {
  const order = localOrderFromServer(raw);
  if (!order) return null;
  const r = raw as Record<string, unknown>;
  const cmds = Array.isArray(r.hubCommands)
    ? r.hubCommands.filter((c): c is string => typeof c === 'string').slice(-MAX_HUB_COMMANDS)
    : [];
  return {
    ...order,
    localCommands: cmds,
    source: r.source === 'local' ? 'local' : 'server',
    ...(typeof r.trackingToken === 'string' && { trackingToken: r.trackingToken }),
  };
}

type Payload = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Lines from the payload alone, for when the hub can't price them (no menu
 * saved yet, or an item its menu doesn't have). The kitchen must still see
 * the order. Each line is charged what the till captured for it
 * (`offline.capturedUnitPrices`: item + options, from the till's menu), else
 * the `basePrice` the till's capture put on the route line. Still an
 * estimate: the server prices it at sync.
 */
function payloadLines(p: Payload): LocalOrderItem[] {
  const items = Array.isArray(p.items) ? (p.items as Payload[]) : [];
  const offline = (p.offline ?? {}) as OfflineCommandFields;
  const ids = offline.lineIds ?? [];
  const captured = Array.isArray(offline.capturedUnitPrices) ? offline.capturedUnitPrices : [];
  return items.map((l, i) => {
    const quantity = Math.max(0, num(l.quantity));
    const basePrice = Math.max(0, num(captured[i] ?? l.basePrice));
    return {
      id: (ids[i] ?? '').toLowerCase(),
      menuItemId: str(l.menuItemId) ?? '',
      name: (str(l.name) ?? 'Item').slice(0, 120),
      quantity,
      basePrice,
      totalPrice: round2(basePrice * quantity),
      status: 'pending',
      taxRate: 0,
      ...(str(l.variantId) && { variantId: str(l.variantId) }),
    };
  });
}

function fallback(
  state: OfflineOrdersState,
  cmd: OfflineCommand,
  ctx: ReducerContext | null,
): OfflineOrdersState {
  const p = cmd.payload as Payload;
  const orderId = commandOrderId(cmd);
  if (!orderId) return state;
  const tax = ctx?.tax ?? FLAT;
  if (cmd.kind === 'order.create') {
    if (state[orderId]) return state;
    const offline = (p.offline ?? {}) as OfflineCommandFields;
    const items = payloadLines(p);
    const pricing = priceOrder({ lines: toPricingLines(items), tax });
    const order: LocalOrder = {
      id: orderId,
      orderNumber: null,
      dailyNumber: null,
      ...(offline.localRef && { localRef: offline.localRef }),
      ...(offline.callLabel && { callLabel: offline.callLabel }),
      orderType: str(p.orderType) ?? 'dine_in',
      tableId: str(p.tableId) ?? null,
      tableNumber: str(p.tableNumber) ?? null,
      status: 'active',
      items,
      pricing,
      discountsApplied: [],
      // An estimate is never "paid": the server decides at sync.
      paymentStatus: 'pending',
      balanceDue: pricing.total,
      amountPaid: 0,
      paymentIds: [],
      paymentIdsKnown: true,
      createdAt: cmd.capturedAt,
      updatedAt: cmd.capturedAt,
      offlineDeviceId: cmd.grantId === 'online' ? null : cmd.deviceId,
      offlineFlags: [],
      localCommands: [cmd.id],
      source: 'local',
      origin: withLines({ create: cmd.id, lines: {} }, items, cmd.id),
    };
    return { ...state, [orderId]: order };
  }
  if (cmd.kind === 'order.addItems') {
    const order = state[orderId];
    if (!order || order.status === 'completed' || order.status === 'cancelled') return state;
    if (order.localCommands.includes(cmd.id)) return state;
    const known = new Set(order.items.map((i) => i.id));
    const fresh = payloadLines(p).filter((i) => i.id && !known.has(i.id));
    const items = [...order.items, ...fresh];
    const live = items.filter((i) => i.status !== 'cancelled');
    const prior = order.pricing;
    const pricing = priceOrder({
      lines: toPricingLines(live),
      // The delivery fee (and its GST, CX5) the order was priced with.
      ...(typeof prior?.deliveryFee === 'number' && prior.deliveryFee > 0 && { deliveryFee: prior.deliveryFee }),
      ...(prior?.deliveryFeeTaxed === true && { deliveryFeeTaxed: true }),
      // TAX-1: as the reducer's re-price (rules at capture for a local order).
      ...(order.source !== 'server' && { supplyAt: order.createdAt }),
      tax: prior?.taxContext ?? tax,
    });
    const balanceDue = round2(Math.max(0, pricing.total - order.amountPaid));
    return {
      ...state,
      [orderId]: {
        ...order,
        items,
        pricing,
        balanceDue,
        paymentStatus:
          balanceDue <= 0 && order.amountPaid > 0 ? 'paid' : order.amountPaid > 0 ? 'partial' : 'pending',
        updatedAt: cmd.capturedAt > order.updatedAt ? cmd.capturedAt : order.updatedAt,
        localCommands: [...order.localCommands, cmd.id],
        origin: withLines(order.origin, fresh, cmd.id),
      },
    };
  }
  return state;
}

/** Two copies of an order that differ only in bookkeeping (folded ids, times). */
function sameEffect(a: LocalOrder, b: LocalOrder): boolean {
  const strip = (o: LocalOrder) => {
    const { hubCommands: _c, updatedAt: _u, ...rest } = hubOrderDto(o);
    return canonicalJson(rest);
  };
  return strip(a) === strip(b);
}

/** What `apply` answers: the changed orders (replica `data`) and which are new. */
export interface HubApplyResult {
  orders: Record<string, Record<string, unknown>>;
  created: string[];
}

/** The replica orders a command reads: its order, and a merge's source. */
export function hubInvolvedOrders(cmd: Pick<OfflineCommand, 'kind' | 'payload'>): string[] {
  const id = commandOrderId(cmd);
  const out = id ? [id] : [];
  if (cmd.kind === 'order.merge') {
    const src = str((cmd.payload as Payload).sourceOrderId)?.toLowerCase();
    if (src && !out.includes(src)) out.push(src);
  }
  return out;
}

/**
 * Apply one command to the hub's copies of the orders it involves. Orders
 * not changed are left out of the answer; a command the hub can't apply (an
 * order it never saw) changes nothing, and the server judges it at sync.
 */
export function hubApply(
  orders: Readonly<Record<string, unknown>>,
  cmd: OfflineCommand,
  ctx: ReducerContext | null,
): HubApplyResult {
  const state: Record<string, LocalOrder> = {};
  for (const [id, raw] of Object.entries(orders)) {
    const o = raw ? localOrderFromHub(raw) : null;
    if (o) state[id.toLowerCase()] = o;
  }
  const before: OfflineOrdersState = state;
  let after: OfflineOrdersState = before;
  if (ctx) after = applyCommand(before, cmd, ctx);
  const orderId = commandOrderId(cmd);
  const unchanged = after === before;
  if (
    unchanged &&
    (cmd.kind === 'order.create' || cmd.kind === 'order.addItems') &&
    !(orderId && before[orderId]?.localCommands.includes(cmd.id))
  ) {
    // The menu couldn't price it (or there is none yet): the kitchen still sees it.
    after = fallback(before, cmd, ctx);
  }
  const out: HubApplyResult = { orders: {}, created: [] };
  for (const [id, order] of Object.entries(after)) {
    const prior = before[id];
    if (prior === order) continue;
    // Same effect (a second void of a line, a bump the kitchen is past):
    // a no-op, so LAN clients see nothing change.
    if (prior && sameEffect(prior, order)) continue;
    out.orders[id] = hubOrderDto(order);
    if (!prior) out.created.push(id);
  }
  return out;
}

/** The runtime object the bundle exposes as `globalThis.LunaHub`. */
export function createHubRuntime() {
  let ctx: ReducerContext | null = null;
  // RX-18: the menu and kit last set, so a delta folds in without the hub
  // handing the whole (multi-MB at retail size) menu back in.
  let held: DeltaMenu | null = null;
  let heldKit: ReducerPricingKit | null = null;
  const parse = (text: string): unknown => JSON.parse(text) as unknown;
  return {
    /** Set the menu and pricing kit; returns the menu revision, or -1 without a menu. */
    setContext(menuJson: string, kitJson: string): number {
      const menu = menuJson ? hubMenuProjection(parse(menuJson)) : null;
      const kit = kitJson ? (parse(kitJson) as ReducerPricingKit | null) : null;
      ctx = reducerContextFrom(menu, kit);
      held = ctx ? (menu as DeltaMenu) : null;
      heldKit = kit;
      return ctx ? ctx.menu.revision : -1;
    },
    /**
     * RX-18: swap the pricing kit, keeping the menu last set (no menu
     * re-parse). Returns the menu revision, or -1 without a menu (the kit is
     * kept for the next `syncMenu`).
     */
    setKit(kitJson: string): number {
      const kit = kitJson ? (parse(kitJson) as ReducerPricingKit | null) : null;
      heldKit = kit;
      if (!held) return -1;
      const next = reducerContextFrom(held, kit);
      if (!next) return -1;
      ctx = next;
      return ctx.menu.revision;
    },
    /**
     * RX-18: fold a menu-changes answer into the menu last set. `=` nothing
     * changed; `!full|gap|projection|shape|none` refetch the menu whole;
     * otherwise the new menu (STAFF projection), JSON, now also the
     * reducer's context.
     */
    syncMenu(deltaJson: string): string {
      if (!held) return '!none';
      let delta: unknown;
      try {
        delta = parse(deltaJson);
      } catch {
        return '!shape';
      }
      const fold = foldMenuDelta(held, delta);
      if (fold.kind === 'resync') return `!${fold.reason}`;
      if (fold.kind === 'unchanged') return '=';
      const menu = hubMenuProjection(fold.menu) as DeltaMenu;
      const next = reducerContextFrom(menu, heldKit);
      if (!next) return '!shape';
      ctx = next;
      held = menu;
      return JSON.stringify(menu);
    },
    /** The menu as the hub stores it (STAFF projection), JSON. */
    projectMenu(menuJson: string): string {
      return JSON.stringify(hubMenuProjection(parse(menuJson)));
    },
    /** '' when the envelope is well formed, else the shape error. */
    check(commandJson: string): string {
      return offlineCommandShapeError(parse(commandJson)) ?? '';
    },
    signingInput(commandJson: string): string {
      return offlineCommandSigningInput(parse(commandJson) as OfflineCommand);
    },
    involved(commandJson: string): string {
      return JSON.stringify(hubInvolvedOrders(parse(commandJson) as OfflineCommand));
    },
    apply(ordersJson: string, commandJson: string): string {
      const orders = parse(ordersJson) as Record<string, unknown>;
      return JSON.stringify(hubApply(orders ?? {}, parse(commandJson) as OfflineCommand, ctx));
    },
  };
}

export type HubRuntime = ReturnType<typeof createHubRuntime>;
