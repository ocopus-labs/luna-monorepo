import type { Prisma } from '@prisma/client';
import type { TableStatus } from '@ocopus/domain';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { ORDER_TABLE_SELECT } from 'src/lib/tables/table-projection';

/**
 * ORD-2 (foundations plan §4): the order core's lifecycle hooks. The order
 * core (`OrderService`) owns the order row; a pack (tables, delivery) owns
 * what an order does to its own rows: seating and freeing a table, the
 * delivery ticket and its zone fee. The core calls every registered hook at
 * fixed points of its flows, and never imports a pack.
 *
 * Registration is a Nest multi-provider: a pack module adds
 * `{ provide: ORDER_LIFECYCLE_HOOKS, useExisting: TheHook }` to its own
 * `providers`, and the order module's `OrderLifecycleHooks` collects every
 * provider under that token (Nest's DiscoveryService) once the app is up.
 *
 * Rules every hook follows:
 *  - **In-transaction hooks** (`afterCreateInTx`, `onAccept`,
 *    `beforeTransfer`, `onTransfer`,
 *    `onMerge`, `onRecall`, `onSettle`) get the order's transaction client
 *    and write only through it, so they commit or roll back with the order;
 *    a hook that throws rolls the whole operation back. No non-DB await
 *    (HTTP, Redis, a queue add) inside them: the order transaction holds a
 *    pool connection.
 *  - Anything that must wait for the commit (a socket event, a best-effort
 *    follow-up write in its own transaction) goes through `afterCommit`: the
 *    core runs those effects, in registration order, after the transaction
 *    committed, and drops them when it rolled back.
 *  - **Pre-transaction hooks** (`beforeCreate`) may read and refuse; they
 *    never write. `beforeSplit` reads and refuses inside the split's
 *    transaction (CH-FX2) and never writes either.
 *  - Hooks run one after another in ascending `order`, then by `name`, so
 *    their statements always come in the same sequence.
 */
export const ORDER_LIFECYCLE_HOOKS = Symbol('ORDER_LIFECYCLE_HOOKS');

/** Queue an effect to run after the order transaction committed. */
export type AfterCommit = (effect: () => void | Promise<void>) => void;

/** An order's table, as `createOrder` returns it (display fields only). */
export type OrderTableRow = Prisma.TableGetPayload<{
  select: typeof ORDER_TABLE_SELECT;
}>;

/** The part of the business `createOrder` already read (no extra query). */
export interface OrderHookOutlet {
  enabledFeatures: string[];
  timezone: string | null;
}

/**
 * `createOrder`, before pricing writes anything. Filled in by the pack that
 * owns the order's table: the core refuses an order naming a table no hook
 * claimed (ORD-11: a foreign id must never reach the FK).
 */
export interface OrderBeforeCreateContext {
  readonly businessId: string;
  readonly orderType: string;
  readonly tableId: string | undefined;
  readonly tableChoice: string | undefined;
  readonly outlet: OrderHookOutlet;
  /** OFF-03a: an offline replay (online or not). */
  readonly offline: OfflineContext | undefined;
  /** An offline replay of a sale that already happened (`!offline.online`). */
  readonly lenient: boolean;
  /**
   * Set by the table pack when `tableId` is this business's table. `drop`:
   * the table can't take the order (offline, out of service): the order is
   * kept without it. `seat`: the order takes the table in its transaction.
   */
  table?: {
    row: OrderTableRow;
    drop: boolean;
    seat: boolean;
    /** Staff chose to seat today's due booking (QA P1-6). */
    seatBooking: boolean;
  };
}

/** `createOrder`, inside the order transaction, after the order's lines. */
export interface OrderCreatedInTxContext {
  readonly businessId: string;
  readonly order: {
    id: string;
    orderNumber: string;
    orderType: string;
    tableId: string | null;
  };
  readonly staffId: string | null;
  readonly staffName: string | null;
  /** What `beforeCreate` decided (the same object). */
  readonly create: OrderBeforeCreateContext;
  /** AG-02: an app order (the app delivers it). */
  readonly app: boolean;
  readonly customerInfo: unknown;
  readonly deliveryLocation: { lat: number; lng: number } | undefined;
  readonly pricing: { deliveryFee?: number; deliveryFeeTax?: number };
  readonly delivery?: {
    zoneId: string | null;
    bandId?: string | null;
    estimatedMinutes?: number | null;
    override?: DeliveryFeeOverrideRecord;
  };
  readonly estimatedCompletionTime: Date | null;
  readonly request: { ipAddress?: string; userAgent?: string } | undefined;
  readonly afterCommit: AfterCommit;
}

/** A `pending_approval` order accepted (QR or online), in its transaction. */
export interface OrderAcceptContext {
  readonly businessId: string;
  readonly order: {
    id: string;
    orderNumber: string;
    orderType: string;
    tableId: string | null;
  };
  readonly staffId: string | null;
  readonly staffName: string | null;
  readonly afterCommit: AfterCommit;
}

/**
 * An order moved to another table, in its transaction, in two steps around
 * the core's write of the order row (so the statements come in the order
 * they always did): `beforeTransfer` checks the target and fills in `target`
 * (the core refuses a transfer no hook handled); `onTransfer`, after the
 * order row moved, frees the source, seats the target and fills in `audit`
 * (merged into the `order.transfer` audit row).
 */
export interface OrderTransferContext {
  readonly businessId: string;
  readonly order: {
    id: string;
    orderNumber: string;
    staffName: string | null;
    customerInfo: unknown;
  };
  readonly sourceTableId: string;
  readonly targetTableId: string;
  readonly staffId: string;
  readonly afterCommit: AfterCommit;
  target?: { tableNumber: string };
  audit?: Record<string, unknown>;
}

/** The source of a merge was cancelled into the target, in the transaction. */
export interface OrderMergeContext {
  readonly businessId: string;
  readonly source: { id: string; tableId: string | null };
  readonly target: { id: string; tableId: string | null };
  readonly staffId: string;
  readonly afterCommit: AfterCommit;
}

/**
 * Some lines split off onto a new order at another table, in the split
 * transaction under the source order's lock (CH-FX2; it ran before the
 * transaction). The table pack checks the target through `tx` (read only)
 * and fills in `target`; it seats the new order after commit (`newOrder` is
 * set by then).
 */
export interface OrderSplitContext {
  readonly businessId: string;
  readonly targetTableId: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly afterCommit: AfterCommit;
  target?: { tableNumber: string };
  newOrder?: { id: string; orderNumber: string };
}

/**
 * A closed order recalled (QA P1-5), in its transaction. The table pack may
 * seat it again and reports what happened in `table` (stamped on the order).
 */
export interface OrderRecallContext {
  readonly businessId: string;
  readonly order: {
    id: string;
    orderNumber: string;
    orderType: string;
    tableId: string | null;
  };
  readonly staffId: string;
  readonly staffName: string | null;
  readonly afterCommit: AfterCommit;
  table?: { outcome: string | null; recallTable: 'reseated' | 'shared' };
}

/**
 * An order closed: completed or cancelled (`status`), or cancelled because
 * its last line was voided (`trigger: 'lines_cancelled'`), in its
 * transaction. The table pack frees the order's table when nothing else
 * holds it and reports it in `table`.
 */
export interface OrderSettleContext {
  readonly businessId: string;
  readonly order: {
    id: string;
    orderSource: string | null;
    tableId: string | null;
  };
  readonly status: 'completed' | 'cancelled';
  readonly trigger: 'status' | 'lines_cancelled';
  /** The order was recalled after a close (its table stays as it is). */
  readonly recalledBefore: boolean;
  /**
   * CQ-23 (PD-14): the order closed by itself because it was paid (the
   * settle-close), not by staff: a table is never freed by it (the floor
   * shows "Paid · Clear table" and staff free it).
   */
  readonly settledClose?: boolean;
  readonly afterCommit: AfterCommit;
  table?: { released: boolean; status: TableStatus | null };
}

/** BE-DLV-07: a manager's delivery fee on a till order, as audited. */
export interface DeliveryFeeOverrideRecord {
  amount: number;
  /** Scrubbed of phone numbers and emails (audit rows are append-only). */
  reason: string;
  /** The zone/band fee it replaced; null when nothing matched. */
  matchedFee: number | null;
}

/** The delivery fee for a till order (the delivery pack's zones and bands). */
export interface OrderDeliveryCharge {
  fee: number;
  source: 'zone' | 'band' | 'none';
  zoneId: string | null;
  zoneName: string | null;
  bandId: string | null;
  bandMaxKm: number | null;
  distanceKm: number | null;
  estimatedMinutes: number | null;
  minOrderAmount: number | null;
  override?: DeliveryFeeOverrideRecord;
}

export interface OrderDeliveryChargeInput {
  businessId: string;
  deliveryLocation?: { lat: number; lng: number };
  deliveryFeeOverride?: { amount: number; reason: string };
  subtotal: number;
  outletAddress: unknown;
  actorRole: string | null | undefined;
}

/** What a pack adds to a KOT: only these fields, never the core's. */
export interface OrderKotExtras {
  /** BE-OO-26: the table session's QR PIN, when table PINs are on. */
  tableQrPin?: string;
}

/** What a KOT adds for a pack (the table session's QR PIN). */
export interface OrderKotContext {
  readonly businessId: string;
  readonly order: { tableId: string | null; orderType: string };
}

/**
 * One pack's hooks. Every method is optional; `order` and `name` make the
 * run order deterministic.
 */
export interface OrderLifecycleHook {
  readonly name: string;
  readonly order: number;
  beforeCreate?(ctx: OrderBeforeCreateContext): Promise<void>;
  afterCreateInTx?(
    tx: Prisma.TransactionClient,
    ctx: OrderCreatedInTxContext,
  ): Promise<void>;
  onAccept?(
    tx: Prisma.TransactionClient,
    ctx: OrderAcceptContext,
  ): Promise<void>;
  beforeTransfer?(
    tx: Prisma.TransactionClient,
    ctx: OrderTransferContext,
  ): Promise<void>;
  onTransfer?(
    tx: Prisma.TransactionClient,
    ctx: OrderTransferContext,
  ): Promise<void>;
  onMerge?(tx: Prisma.TransactionClient, ctx: OrderMergeContext): Promise<void>;
  beforeSplit?(
    tx: Prisma.TransactionClient,
    ctx: OrderSplitContext,
  ): Promise<void>;
  onRecall?(
    tx: Prisma.TransactionClient,
    ctx: OrderRecallContext,
  ): Promise<void>;
  onSettle?(
    tx: Prisma.TransactionClient,
    ctx: OrderSettleContext,
  ): Promise<void>;
  /** Provider: the delivery fee. The first hook that has it answers. */
  deliveryCharge?(
    input: OrderDeliveryChargeInput,
  ): Promise<OrderDeliveryCharge>;
  /** Provider: extra KOT fields (merged in hook order). */
  kotExtras?(ctx: OrderKotContext): Promise<OrderKotExtras>;
}

/**
 * The effects queued during one order operation, run after its commit. A
 * rolled-back operation never calls `run`, so its effects are dropped.
 */
export class AfterCommitEffects {
  private readonly effects: Array<() => void | Promise<void>> = [];
  readonly add: AfterCommit = (effect) => {
    this.effects.push(effect);
  };
  /** Run every effect in order; an effect that throws stops the rest. */
  async run(): Promise<void> {
    const queued = this.effects.splice(0);
    for (const effect of queued) await effect();
  }
}
