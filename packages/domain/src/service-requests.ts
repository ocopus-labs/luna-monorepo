/**
 * Call staff from the table QR (restroiq-gaps-brief §2, WC-01..05): a guest
 * asks for a waiter, the bill or water; everyone on the floor sees it and the
 * first to tap "On my way" owns it. Shared by the API (validation, sweep,
 * socket payloads) and the web app (labels, timers, icons).
 */

/** What a guest can ask for (D-WC-2). Custom types are WC-08. */
export const SERVICE_REQUEST_TYPES = ['waiter', 'bill', 'water'] as const;
export type ServiceRequestType = (typeof SERVICE_REQUEST_TYPES)[number];

/**
 * `open → acknowledged → resolved`; `open | acknowledged → cancelled` (the
 * guest); `open → expired` (nobody came within 15 min: a missed call).
 */
export const SERVICE_REQUEST_STATUSES = [
  'open',
  'acknowledged',
  'resolved',
  'cancelled',
  'expired',
] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];

/** Still waiting on staff: one per type per table (partial unique index). */
export const SERVICE_REQUEST_LIVE_STATUSES = ['open', 'acknowledged'] as const;

export function isServiceRequestType(v: unknown): v is ServiceRequestType {
  return typeof v === 'string' && (SERVICE_REQUEST_TYPES as readonly string[]).includes(v);
}

export function isLiveServiceRequest(status: string): boolean {
  return (SERVICE_REQUEST_LIVE_STATUSES as readonly string[]).includes(status);
}

/** D-WC-7 and the §2.5 anti-spam table. */
export const SERVICE_REQUEST_LIMITS = {
  /** After a resolve or expiry of the same type at the same table. */
  cooldownMs: 60_000,
  /** `open` this long with nobody acknowledging → `expired`. */
  expireOpenMs: 15 * 60_000,
  /** `acknowledged` this long → `resolved` automatically. */
  autoResolveMs: 10 * 60_000,
  /** The floor badge and the staff row turn to the warning tone. */
  warnAfterMs: 2 * 60_000,
  /** Calls per device per hour, and per table per hour (Redis). */
  devicePerHour: 10,
  tablePerHour: 20,
  /** "Mute calls" on a table (MANAGER+). */
  muteMinutesDefault: 30,
  muteMinutesMax: 240,
  /** The guest page re-reads its calls this often while one is open. */
  guestPollMs: 5_000,
} as const;

/** Socket events on the business room (`/orders`), after commit. */
export const SERVICE_REQUEST_SOCKET_EVENTS = {
  requested: 'service:requested',
  updated: 'service:updated',
} as const;

/**
 * The socket payload: no money and no guest identifiers, so it is safe for
 * every member of the business room (§2.6).
 */
export interface ServiceRequestSocketPayload {
  id: string;
  tableId: string;
  tableLabel: string;
  type: ServiceRequestType;
  status: ServiceRequestStatus;
  /** The staff member who tapped On my way (a user id, never a guest's). */
  ackById: string | null;
  ackByName: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
}

/** Copy, per type: the guest's button, and the staff line ("Table 4 · Bring the bill"). */
export const SERVICE_REQUEST_COPY: Readonly<
  Record<ServiceRequestType, { readonly guest: string; readonly staff: string; readonly strip: string }>
> = {
  waiter: { guest: 'Call waiter', staff: 'Call waiter', strip: 'Waiter called' },
  bill: { guest: 'Bring the bill', staff: 'Bring the bill', strip: 'Bill requested' },
  water: { guest: 'Water', staff: 'Water', strip: 'Water requested' },
};
