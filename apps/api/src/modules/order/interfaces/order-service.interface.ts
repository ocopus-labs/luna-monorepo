/**
 * Types `OrderService` takes and returns (CH-5: moved out of
 * `order.service.ts`, unchanged). `order.service.ts` re-exports the ones it
 * always exported, so importers don't change.
 */
import type { BusinessId, UserId } from '@ocopus/domain';
import type { OrderQuotaHint } from 'src/lib/billing';
import type { CommissionRate } from 'src/lib/commission';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { OrderItem } from './order.interface';

/** Request facts a staff route passes to `createOrder`. */
export interface CreateOrderContext {
  ipAddress?: string;
  userAgent?: string;
  actorRole?: string;
  /**
   * The plan's order limit from the business's cached access state (perf
   * PR 2); without it `createOrder` resolves the plan before its transaction.
   */
  quota?: OrderQuotaHint | null;
}

/**
 * Provenance and links another *service* stamps on an order it is creating.
 *
 * Deliberately not part of `CreateOrderDto`: nothing here is validated by the
 * request pipe, because nothing here may ever come from a request body. A
 * client that could set `appointmentId` could attach its order to someone
 * else's booking; a client that could set `orderSource` could launder a
 * walk-in into booked revenue. `OrderController` does not pass this argument
 * at all.
 */
export interface CreateOrderOptions {
  /** Overrides the `pos` column default. `appointment` is the first non-POS caller inside the till. */
  orderSource?: string;
  /** Free-text analytics dimension alongside `orderType`. */
  orderChannel?: string;
  /**
   * Claim this appointment for the order being created, in the same
   * transaction that creates it.
   *
   * Doing it here rather than in a follow-up write is the whole point:
   * `Appointment.orderId` is unique, so two tills checking the same
   * appointment out at once must produce one order, not two. The claim is a
   * conditional `updateMany` on `orderId: null`; the loser matches no rows,
   * throws, and takes its own half-written order down with it. A post-commit
   * link would instead leave an orphan order with real money attached to it.
   */
  appointmentId?: string;
  /**
   * RX-70: the estimate this order is converted from. Claimed inside the
   * order transaction like `appointmentId`: a conditional `updateMany` on
   * an open, unconverted estimate of this business; the loser of two
   * conversions matches nothing, throws and rolls its order back. Never
   * from a request body (`OrderController` doesn't pass options).
   */
  estimateId?: string;
  /**
   * RX-70: what the conversion confirmed. The claim also requires the
   * estimate unchanged since it was read (`updatedAt`), and the order's
   * server-priced total to be the one the manager saw (`total`); otherwise
   * 409 and the order rolls back.
   */
  estimateClaim?: { updatedAt: Date; total: number };
  /**
   * Who performed each line, as `BusinessUser` ids aligned to `dto.items` by
   * index. Drives commission; a `null` entry earns nothing.
   *
   * Index alignment rather than a field on `OrderItemDto` is on purpose.
   * `items` is the validated request body, and a client that could name the
   * performing staff could route another member's commission to itself. This
   * sits in the options argument, which no controller passes and no request can
   * reach — and the one caller that does pass it builds both arrays in the same
   * loop, so the alignment is local rather than a contract across a boundary.
   */
  performedBy?: (string | null)[];
  /**
   * Bill for work already performed, even if the catalog has since marked the
   * service unavailable.
   *
   * The availability flag means "do not let anyone order this now" — a
   * treatment withdrawn because the stylist who performed it has left. It
   * cannot mean "never invoice the appointment where it was performed
   * yesterday", which is what refusing here would amount to. Prices are still
   * validated; only the availability gate is lifted.
   */
  allowUnavailableItems?: boolean;
  /**
   * OFF-03a: the order replays an offline command (built by the sync
   * endpoint from a verified, signed command; never from a request body).
   * Client-minted order and line ids, price-book pricing, stock-outs and
   * 86'd items sold and flagged, an unseatable table left unseated, offline
   * discount caps instead of a manager token, and the `sync_commands` row
   * written in the order transaction.
   */
  offline?: OfflineContext;
}

/** OFF-03a: a KOT a device printed locally (`order.kot` payload). */
export interface OfflineKotPrint {
  /** Device time of the print, ISO. */
  printedAt?: string;
  /** The order lines the ticket carried. */
  lineIds?: string[];
}

/** One line of a quote, as the server priced it (`POST /orders/quote`). */
export interface QuoteLine {
  lineIndex: number;
  menuItemId: string;
  /** CAT-9: the variant priced. */
  variantId?: string;
  name: string;
  quantity: number;
  basePrice: number;
  modifierUnitPrice: number;
  totalPrice: number;
  taxRate: number;
  /**
   * CQ-6A: the rate rule that set `taxRate` (`in-apparel-62-gt`), so the
   * till can say why (`explainTaxRule`). Absent = the item's own rate.
   */
  taxRule?: string;
  /** RX-20: what the line's own discount takes off `totalPrice`. */
  lineDiscountAmount?: number;
  /** RX-21: the scheme that took the most off the line. */
  promotionId?: string;
  /** RX-21: its name, for the till. */
  promotionName?: string;
  /** RX-21: what schemes took off `totalPrice` (before the line discount). */
  promotionAmount?: number;
}

/** Filters on `GET …/orders` and `GET …/orders/summary`. */
export interface OrderListFilters {
  status?: string;
  paymentStatus?: string;
  orderType?: string;
  fromDate?: Date;
  toDate?: Date;
  completedFrom?: Date;
  completedTo?: Date;
  /** RX-20: sold by this team member (user id): the order's salesperson or a line's. */
  salesStaffId?: string;
}

/** Who is acting, for checks that depend on the member's role. */
export interface OrderActor {
  role?: string | null;
  /** The signed-in user; manager approvals are bound to them. */
  userId?: UserId | null;
  /** Display name, for a table session an accept starts (BE-OO-25). */
  name?: string | null;
}

/**
 * CH-5: an {@link OrderActor} bound to the business it acts in (and the
 * device, for an offline replay). The argument object the later CH PRs
 * switch the string-heavy public signatures to; nothing takes it yet.
 */
export interface ScopedOrderActor extends OrderActor {
  businessId: BusinessId;
  userId: UserId | null;
  role?: string | null;
  /** The registered device an offline command came from. */
  deviceId?: string;
}

/** A line's kitchen status. */
export type ItemStatus = OrderItem['status'];

/** RX-20: a salesperson named on an order, as `resolveSalespeople` read them. */
export interface SalespersonMember {
  /** `business_users.id` (what `staff_commissions` references). */
  memberId: string;
  rate: CommissionRate | null;
}

/** RX-20: the salespeople on an order (user ids), checked against the team. */
export interface SalespeopleOnOrder {
  salesStaffId: string | null;
  /** Per submitted line, its own seller (null = the order's). */
  soldBy: (string | null)[];
  /** By user id. */
  members: Map<string, SalespersonMember>;
  /** Ids a synced offline sale named that aren't active members (dropped). */
  dropped: string[];
}
