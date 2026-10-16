/**
 * In-process events the push module listens to (pwa-brief §6.1,
 * native-apps-brief §6.3) that no other listener had a reason to emit
 * before. Every emitter is fire-and-forget and runs **after** its write
 * committed; a failed push never turns into an error response.
 *
 * None of them carries money, customer names, phones or order items: the
 * push path only ever needs ids, the table label and counts.
 */

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

function emitSafely(
  emitter: Emitter | undefined,
  event: string,
  payload: unknown,
): void {
  if (!emitter) return;
  try {
    emitter.emit(event, payload);
  } catch {
    // Push is a nudge; orders still reach staff by socket and poll.
  }
}

/**
 * A guest placed a QR or online order that waits for a staff decision
 * (`pending_approval`). E1 (QR, decided by the floor) or E2 (needs a
 * manager). The staff-side `order.created` isn't emitted for these.
 */
export const ORDER_AWAITING_APPROVAL_EVENT = 'order.awaiting_approval';

export class OrderAwaitingApprovalEvent {
  constructor(
    public readonly businessId: string,
    public readonly orderId: string,
  ) {}
}

export function emitOrderAwaitingApproval(
  emitter: Emitter | undefined,
  businessId: string,
  orderId: string,
): void {
  emitSafely(
    emitter,
    ORDER_AWAITING_APPROVAL_EVENT,
    new OrderAwaitingApprovalEvent(businessId, orderId),
  );
}

/** A guest called staff from the table QR page (E6, call staff). */
export const SERVICE_REQUEST_CREATED_EVENT = 'service_request.created';

export class ServiceRequestCreatedEvent {
  constructor(
    public readonly businessId: string,
    public readonly requestId: string,
  ) {}
}

export function emitServiceRequestCreated(
  emitter: Emitter | undefined,
  businessId: string,
  requestId: string,
): void {
  emitSafely(
    emitter,
    SERVICE_REQUEST_CREATED_EVENT,
    new ServiceRequestCreatedEvent(businessId, requestId),
  );
}

/**
 * The summary of a closed business day was rendered (E7). Carries no
 * figures: the push says only that it is ready (native-apps-brief §6.4).
 */
export const DAILY_SUMMARY_READY_EVENT = 'daily_summary.ready';

export class DailySummaryReadyEvent {
  constructor(
    public readonly businessId: string,
    /** The business day (YYYY-MM-DD, business timezone). */
    public readonly businessDay: string,
  ) {}
}

/** The once-per-business-day key for E7 (fan-out dedupe, kept in `notification_logs.metadata.dedupe`). */
export function dailySummaryPushKey(
  businessId: string,
  businessDay: string,
): string {
  return `e7:${businessId}:${businessDay}`;
}

export function emitDailySummaryReady(
  emitter: Emitter | undefined,
  businessId: string,
  businessDay: string,
): void {
  emitSafely(
    emitter,
    DAILY_SUMMARY_READY_EVENT,
    new DailySummaryReadyEvent(businessId, businessDay),
  );
}

/**
 * E9 skeleton (native-apps-brief §6.3): a device of the business needs a
 * manager. The producers are later items: NAT-12 (outbox `needs_review` /
 * `failed`), NAT-05 (printer offline > 5 min) and the client minimum
 * version. The push path is complete, so emitting this is all they add.
 */
export const DEVICE_ATTENTION_EVENT = 'device.attention';

export const DEVICE_ATTENTION_ISSUES = [
  'outbox_needs_review',
  'printer_offline',
  'app_too_old',
  // OFF-07 (offline-write-brief §9): an offline discount past the device's
  // limits, or an approval the server refused, synced (applied and flagged).
  'offline_over_limit',
] as const;
export type DeviceAttentionIssue = (typeof DEVICE_ATTENTION_ISSUES)[number];

export class DeviceAttentionEvent {
  constructor(
    public readonly businessId: string,
    public readonly deviceId: string,
    public readonly issue: DeviceAttentionIssue,
  ) {}
}

export function emitDeviceAttention(
  emitter: Emitter | undefined,
  event: DeviceAttentionEvent,
): void {
  emitSafely(emitter, DEVICE_ATTENTION_EVENT, event);
}

/**
 * A till asked for a remote manager approval (E8, BE-NAT-01). Carries ids
 * only: the push never says what or how much (native-apps-brief §6.4).
 */
export const APPROVAL_REQUESTED_EVENT = 'manager_approval.requested';

export class ApprovalRequestedEvent {
  constructor(
    public readonly businessId: string,
    public readonly requestId: string,
    /** The requesting cashier: never told about their own request. */
    public readonly actorUserId: string,
  ) {}
}

export function emitApprovalRequested(
  emitter: Emitter | undefined,
  event: ApprovalRequestedEvent,
): void {
  emitSafely(emitter, APPROVAL_REQUESTED_EVENT, event);
}
