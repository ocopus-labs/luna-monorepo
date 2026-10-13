import {
  PUSH_EVENTS,
  PUSH_LIMITS,
  USER_ROLES,
  canDecidePendingOrder,
  canSeeRevenue,
  getEffectivePermissions,
  getRoleRank,
  pushEventEnabled,
  type PushChannel,
  type PushEventKey,
} from '@ocopus/domain';

/**
 * Who gets a push (pwa-brief §6.3, native-apps-brief §6.3). Pure and
 * unit-tested: the fan-out loads the rows and this decides. Recipients are
 * always recomputed from **live** membership and roles at send time, so a
 * missed membership-removal hook can't leak an alert.
 *
 * Role rules worth stating:
 * - E7 (daily summary) never reaches STAFF or ACCOUNTANT, whatever their
 *   toggles say. A MANAGER qualifies by role (`canSeeRevenue` is role-only,
 *   with no per-member finance permission yet) and must opt in.
 * - E1 reaches exactly the members who may accept that order
 *   (`canDecidePendingOrder`, the accept guard's own predicate).
 * - E3 reaches only the order's waiter (the acceptor for a QR order).
 */

export interface RecipientMember {
  userId: string;
  role: string;
  permissions?: readonly string[] | null;
}

export interface RecipientPrefs {
  enabled: boolean;
  events: Readonly<Record<string, unknown>> | null;
  quietStart: string | null;
  quietEnd: string | null;
}

export interface RecipientSubscription {
  id: string;
  userId: string;
  channel: PushChannel;
  /** This business's row on that device; null = the business is off there. */
  prefs: RecipientPrefs | null;
}

/** The order facts the role rules need (never amounts or customer data). */
export interface RecipientOrder {
  orderSource: string | null;
  orderType: string | null;
  staffId: string | null;
  acceptedById: string | null;
}

export interface RecipientInput {
  event: PushEventKey;
  /** Active members of an active business (the caller filters status). */
  members: readonly RecipientMember[];
  subscriptions: readonly RecipientSubscription[];
  order?: RecipientOrder | null;
  /** Who caused it (marked ready, placed a staff order): never told. */
  actorUserId?: string | null;
  /** STAFF with an open clock-in shift right now. */
  onShiftUserIds: ReadonlySet<string>;
  /**
   * D-B5 fallback: null when the business uses clock-in (the shift rule
   * applies); otherwise whether it is inside opening hours now.
   */
  openingHoursFallback: boolean | null;
  /** Minutes since local midnight in the business timezone (quiet hours). */
  localMinutes: number;
}

export interface Recipient {
  userId: string;
  subscriptionId: string;
  channel: PushChannel;
}

/** Events a STAFF member gets only while on shift (D-B5; E6 per native §6.3). */
const SHIFT_BOUND: ReadonlySet<PushEventKey> = new Set([
  'qr_waiting',
  'order_ready',
  'waiter_call',
]);

function rank(role: string): number {
  return getRoleRank(role);
}

/** Whether this member may get this event at all, before devices and prefs. */
export function memberEligible(
  event: PushEventKey,
  member: RecipientMember,
  order: RecipientOrder | null | undefined,
): boolean {
  const role = member.role;
  if (!(PUSH_EVENTS[event].roles as readonly string[]).includes(role))
    return false;
  switch (event) {
    case 'qr_waiting':
      return !!order && canDecidePendingOrder(role, order);
    case 'manager_approval':
    case 'approval_request':
    case 'device_attention':
      return rank(role) >= rank(USER_ROLES.MANAGER);
    case 'order_ready': {
      if (!order) return false;
      const waiter =
        order.orderSource === 'customer_qr' || order.orderSource === 'online'
          ? (order.acceptedById ?? order.staffId)
          : (order.staffId ?? order.acceptedById);
      return !!waiter && waiter === member.userId;
    }
    case 'count_variance':
      return (
        role === USER_ROLES.RESTAURANT_OWNER ||
        role === USER_ROLES.FRANCHISE_OWNER
      );
    case 'low_stock':
      return (
        rank(role) >= rank(USER_ROLES.MANAGER) &&
        getEffectivePermissions(role, member.permissions).includes(
          'inventory:read',
        )
      );
    case 'waiter_call':
      return role === USER_ROLES.STAFF;
    case 'daily_summary':
      // Belt and braces: the catalogue already leaves them out.
      if (role === USER_ROLES.STAFF || role === USER_ROLES.ACCOUNTANT)
        return false;
      if (
        role === USER_ROLES.RESTAURANT_OWNER ||
        role === USER_ROLES.FRANCHISE_OWNER
      )
        return true;
      return role === USER_ROLES.MANAGER && canSeeRevenue(role);
  }
}

function hhmm(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

/** Whether `minutes` falls inside a quiet window (which may cross midnight). */
export function inQuietHours(
  quietStart: string | null,
  quietEnd: string | null,
  minutes: number,
): boolean {
  if (!quietStart || !quietEnd) return false;
  const start = hhmm(quietStart);
  const end = hhmm(quietEnd);
  if (Number.isNaN(start) || Number.isNaN(end) || start === end) return false;
  return start < end
    ? minutes >= start && minutes < end
    : minutes >= start || minutes < end;
}

/** The devices that get this push. */
export function resolveRecipients(input: RecipientInput): Recipient[] {
  const members = new Map<string, RecipientMember>();
  for (const m of input.members) {
    if (m.userId === input.actorUserId) continue;
    if (!memberEligible(input.event, m, input.order)) continue;
    if (m.role === USER_ROLES.STAFF && SHIFT_BOUND.has(input.event)) {
      const onShift =
        input.openingHoursFallback === null
          ? input.onShiftUserIds.has(m.userId)
          : input.openingHoursFallback;
      if (!onShift) continue;
    }
    members.set(m.userId, m);
  }

  const out: Recipient[] = [];
  const seen = new Set<string>();
  for (const sub of input.subscriptions) {
    const member = members.get(sub.userId);
    if (!member || !sub.prefs || !sub.prefs.enabled || seen.has(sub.id))
      continue;
    if (!pushEventEnabled(input.event, member.role, sub.prefs.events)) continue;
    if (
      inQuietHours(sub.prefs.quietStart, sub.prefs.quietEnd, input.localMinutes)
    )
      continue;
    seen.add(sub.id);
    out.push({
      userId: sub.userId,
      subscriptionId: sub.id,
      channel: sub.channel,
    });
  }
  return out;
}

export type CapDecision = 'send' | 'summary' | 'drop';

/**
 * The per-user cap (pwa-brief §6.3 step 6): `count` is this user's pushes
 * for this business in the current hour, including this one. Up to the cap
 * they go out; the first one over becomes a single "N more alerts" summary;
 * the rest are dropped.
 */
export function perUserCapDecision(
  count: number | null,
  cap: number = PUSH_LIMITS.perUserPerHour,
): CapDecision {
  if (count === null || count <= cap) return 'send';
  return count === cap + 1 ? 'summary' : 'drop';
}
