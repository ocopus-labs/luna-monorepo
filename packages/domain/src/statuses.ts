/**
 * Operational status and type vocabularies (appointments, reservations,
 * waitlist, tables, inventory, delivery, purchase orders, team, business,
 * franchise, subscription, loyalty). Each list is what the API validates or
 * writes; the comment names the column or DTO it belongs to.
 *
 * Spelling note: orders, appointments, POs and reservations use `cancelled`;
 * subscriptions use `canceled` (Dodo's vocabulary).
 */

// ── Appointments ───────────────────────────────────────────────────────

/**
 * `Appointment.status`. Which of these free a slot is fixed by the
 * `add_appointment_overlap_constraint` migration; adding a status that should
 * also free one needs a forward migration, not just a change here.
 */
export const APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'checked_in',
  'in_progress',
  'completed',
  'cancelled',
  'no_show',
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const APPOINTMENT_SOURCES = ['pos', 'online', 'phone', 'walk_in'] as const;
export type AppointmentSource = (typeof APPOINTMENT_SOURCES)[number];

// ── Reservations and waitlist ──────────────────────────────────────────

export const RESERVATION_STATUSES = [
  'pending',
  'confirmed',
  'seated',
  'completed',
  'cancelled',
  'no_show',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** `WaitlistEntry.status` (service-written; no DTO enum). */
export const WAITLIST_STATUSES = [
  'waiting',
  'notified',
  'seated',
  'cancelled',
  'no_show',
] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

// ── Tables ─────────────────────────────────────────────────────────────

export const TABLE_STATUSES = {
  AVAILABLE: 'available',
  OCCUPIED: 'occupied',
  RESERVED: 'reserved',
  MAINTENANCE: 'maintenance',
  OUT_OF_SERVICE: 'out_of_service',
} as const;
export type TableStatus = (typeof TABLE_STATUSES)[keyof typeof TABLE_STATUSES];

/**
 * Table shapes on the floor plan. `booth` has a bench on one or two sides
 * (`seatLayout.benchSides`); `high_top` is a bar-height table, drawn round.
 * Sizing and chair rules are in `floor-plan.ts`.
 */
export const TABLE_SHAPES = [
  'square',
  'round',
  'rectangle',
  'oval',
  'booth',
  'high_top',
] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];

// ── Inventory and purchasing ───────────────────────────────────────────

export const INVENTORY_STATUSES = {
  IN_STOCK: 'in_stock',
  LOW_STOCK: 'low_stock',
  OUT_OF_STOCK: 'out_of_stock',
  DISCONTINUED: 'discontinued',
} as const;
export type InventoryStatus =
  (typeof INVENTORY_STATUSES)[keyof typeof INVENTORY_STATUSES];

/** Stock transaction types (`InventoryTransaction.type`). */
export const STOCK_TRANSACTION_TYPES = {
  ADD: 'add',
  REMOVE: 'remove',
  ADJUST: 'adjust',
  WASTE: 'waste',
  TRANSFER: 'transfer',
} as const;
export type StockTransactionType =
  (typeof STOCK_TRANSACTION_TYPES)[keyof typeof STOCK_TRANSACTION_TYPES];

export const INVENTORY_UNITS = [
  'kg',
  'g',
  'mg',
  'l',
  'ml',
  'piece',
  'dozen',
  'box',
  'pack',
  'bottle',
  'can',
  'bag',
] as const;
export type InventoryUnit = (typeof INVENTORY_UNITS)[number];

export const INVENTORY_CATEGORIES = [
  'raw_materials',
  'beverages',
  'dairy',
  'meat',
  'seafood',
  'vegetables',
  'fruits',
  'spices',
  'condiments',
  'packaging',
  'cleaning',
  'equipment',
  // Service verticals (BE-INV-29): salon retail stock, back-bar products used
  // on clients, and consumables (gloves, foils).
  'retail',
  'professional',
  'consumables',
  // CQ-17b: what a clothing shop buys (a supplier's "what they sell").
  'garments',
  'fabric',
  'accessories',
  'other',
] as const;
export type InventoryCategory = (typeof INVENTORY_CATEGORIES)[number];

export const PURCHASE_ORDER_STATUSES = {
  DRAFT: 'draft',
  /** RX-03: sent above the approval threshold by a non-owner; an owner approves (→ sent) or rejects (→ draft). */
  PENDING_APPROVAL: 'pending_approval',
  SENT: 'sent',
  PARTIALLY_RECEIVED: 'partially_received',
  RECEIVED: 'received',
  CANCELLED: 'cancelled',
} as const;
export type PurchaseOrderStatus =
  (typeof PURCHASE_ORDER_STATUSES)[keyof typeof PURCHASE_ORDER_STATUSES];

// ── Delivery ───────────────────────────────────────────────────────────

/** `Delivery.status`; `pending` is the initial value only. */
export const DELIVERY_STATUSES = [
  'pending',
  'assigned',
  'picked_up',
  'in_transit',
  'delivered',
  'failed',
  // Set by the server when the order is cancelled (BE-DLV-01); not settable.
  'cancelled',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Statuses `UpdateDeliveryStatusDto` accepts. */
export const SETTABLE_DELIVERY_STATUSES = [
  'assigned',
  'picked_up',
  'in_transit',
  'delivered',
  'failed',
] as const;

/** `DeliveryDriver.status` (the service writes `busy`/`available`). */
export const DRIVER_STATUSES = ['available', 'busy', 'offline'] as const;
export type DriverStatus = (typeof DRIVER_STATUSES)[number];

// ── Team ───────────────────────────────────────────────────────────────

export const TEAM_MEMBER_STATUSES = {
  ACTIVE: 'active',
  INACTIVE: 'inactive',
  SUSPENDED: 'suspended',
} as const;
export type TeamMemberStatus =
  (typeof TEAM_MEMBER_STATUSES)[keyof typeof TEAM_MEMBER_STATUSES];

export const TEAM_INVITATION_STATUSES = [
  'pending',
  'accepted',
  'expired',
  'cancelled',
] as const;
export type TeamInvitationStatus = (typeof TEAM_INVITATION_STATUSES)[number];

/** `StaffShift.status` (clock in/out). */
export const STAFF_CLOCK_STATUSES = ['active', 'completed'] as const;

/** `Shift.status` (the rota). Cancel keeps the row (BE-TEAM-23). */
export const SHIFT_STATUSES = ['scheduled', 'cancelled'] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

/** `LeaveRequest.status`. `cancelled` = withdrawn by the requester (BE-TEAM-25). */
export const LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];

// ── Business, franchise, subscription ──────────────────────────────────

/** `Restaurant.status`, as the admin endpoint accepts it. */
export const BUSINESS_STATUSES = ['active', 'suspended', 'inactive', 'deleted'] as const;
export type BusinessStatus = (typeof BUSINESS_STATUSES)[number];

/** Statuses `UpdateFranchiseDto` accepts (`deleted` is soft-delete only). */
export const FRANCHISE_STATUSES = ['active', 'suspended'] as const;
export type FranchiseStatus = (typeof FRANCHISE_STATUSES)[number];

export const FRANCHISE_BUSINESS_MODES = ['local', 'franchise', 'hybrid'] as const;

/** `Subscription.status` (note `canceled`, one L). */
export const SUBSCRIPTION_STATUSES = [
  'active',
  'past_due',
  'canceled',
  'trialing',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

// ── Customers and loyalty ──────────────────────────────────────────────

// `CUSTOMER_STATUSES` lives in customers.ts (adds erased and merged).

/** `LoyaltyTransaction.type`; `reverse` is written on refunds and cancellations. */
export const LOYALTY_TRANSACTION_TYPES = [
  'earn',
  'redeem',
  // Customers phase B: points given back when a redemption is removed, the
  // order is cancelled, or the bill is refunded (pro rata).
  'redeem_release',
  'adjust',
  'expire',
  'reverse',
  // Customers phase A (customers-brief §8): merge moves the balance between
  // accounts; erase zeroes it.
  'merge_in',
  'merge_out',
  'erase',
] as const;
export type LoyaltyTransactionType = (typeof LOYALTY_TRANSACTION_TYPES)[number];

/** `LoyaltyTransaction.sourceType`: what caused a ledger row. */
export const LOYALTY_SOURCE_TYPES = [
  'order',
  'manual',
  'referral',
  'promotion',
  'merge',
  'erase',
  'expiry',
] as const;
export type LoyaltySourceType = (typeof LOYALTY_SOURCE_TYPES)[number];

/** Loyalty promotion types the API accepts (`free_item` stays hidden, D13). */
export const LOYALTY_PROMOTION_TYPES = ['bonus_points', 'multiplier'] as const;
export type LoyaltyPromotionType = (typeof LOYALTY_PROMOTION_TYPES)[number];

/** Promotion status, computed server-side in the business timezone. */
export const LOYALTY_PROMOTION_STATUSES = ['scheduled', 'active', 'ended', 'inactive'] as const;
export type LoyaltyPromotionStatus = (typeof LOYALTY_PROMOTION_STATUSES)[number];
