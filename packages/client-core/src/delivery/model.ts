import {
  ACTIVE_DELIVERY_STATUSES,
  DELIVERY_TRANSITIONS,
  REASSIGNABLE_DELIVERY_STATUSES,
  isTerminalDeliveryStatus,
  parseRing,
  type DeliveryStatus,
  type LatLng,
} from '@ocopus/domain/browser';

/**
 * The staff delivery models (delivery-brief §3–§5, CX6). Parsers are total:
 * a missing or malformed field becomes a safe default, never a throw, so one
 * odd row can't blank the board. Money stays the API's decimal string
 * (`"40.00"`, BE-DLV-06); the client never does fee arithmetic. Guest names,
 * phones and addresses live in memory only.
 */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const sn = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const nn = (v: unknown): number | null => {
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
};
const money = (v: unknown): string => {
  const x = nn(v);
  return x === null ? '0.00' : x.toFixed(2);
};
const list = (raw: unknown, key: string): unknown[] =>
  Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw[key])
      ? (raw[key] as unknown[])
      : [];
const point = (v: unknown): { lat: number; lng: number } | null => {
  if (!isRecord(v)) return null;
  const lat = nn(v.lat);
  const lng = nn(v.lng);
  return lat === null || lng === null ? null : { lat, lng };
};

// ── Board ──────────────────────────────────────────────────────────────

/**
 * The board's columns (brief §3.1): a failed delivery waiting for staff
 * ("Needs action", QA-5), the four live stages, then Done.
 */
export const DELIVERY_STAGES = ['needs_action', 'pending', 'assigned', 'picked_up', 'in_transit', 'done'] as const;
export type DeliveryStage = (typeof DELIVERY_STAGES)[number];

export function deliveryStage(status: string, needsAction = false): DeliveryStage {
  if (needsAction) return 'needs_action';
  return (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(status)
    ? (status as DeliveryStage)
    : 'done';
}

/** QA-5: why a delivery can't go out yet (the board hides the advance buttons). */
export type DeliveryDispatchBlock = 'not_accepted' | 'awaiting_online_payment';
const dispatchBlockOf = (v: unknown): DeliveryDispatchBlock | null =>
  v === 'not_accepted' || v === 'awaiting_online_payment' ? v : null;

/** How far along a status is, for keeping the most advanced duplicate. */
const PROGRESS: Readonly<Record<string, number>> = {
  pending: 0,
  assigned: 1,
  picked_up: 2,
  in_transit: 3,
  delivered: 4,
  failed: 4,
  cancelled: 4,
};

export interface DeliveryBoardOrder {
  readonly id: string;
  readonly orderNumber: string;
  readonly dailyNumber: number | null;
  readonly status: string;
  readonly orderType: string;
  readonly paymentStatus: string;
  /** Still to collect at the door (decimal string). */
  readonly balanceDue: string;
  /** The guest's checkout method (`cash`, `card`, `online`, …), or null. */
  readonly paymentMethod: string | null;
  readonly createdAt: string;
}

export interface DeliveryDriverRef {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly vehicleType: string | null;
}

export interface DeliveryBoardItem {
  readonly id: string;
  readonly orderId: string;
  readonly status: string;
  readonly stage: DeliveryStage;
  readonly order: DeliveryBoardOrder;
  readonly customerName: string | null;
  /** The guest's full number: MANAGER+ only (QA-6), null for STAFF. */
  readonly customerPhone: string | null;
  /** `•••• 3210` for every role ('' without a phone). */
  readonly customerPhoneMasked: string;
  readonly customerAddress: string;
  /** The exact pin: MANAGER+ only (QA-6); STAFF share the rider link instead. */
  readonly location: { readonly lat: number; readonly lng: number } | null;
  /** The order has a pin this role doesn't see (STAFF). */
  readonly pinHidden: boolean;
  readonly notes: string | null;
  readonly deliveryFee: string;
  readonly feeTax: string;
  readonly zone: { readonly id: string; readonly name: string } | null;
  readonly band: { readonly id: string; readonly maxKm: number } | null;
  readonly estimatedMinutes: number | null;
  readonly etaFrom: string | null;
  readonly etaTo: string | null;
  readonly driver: DeliveryDriverRef | null;
  readonly assignedAt: string | null;
  readonly pickedUpAt: string | null;
  readonly deliveredAt: string | null;
  readonly endedAt: string | null;
  readonly failedReason: string | null;
  readonly createdAt: string;
  readonly riderLinkActive: boolean;
  readonly riderLinkExpiresAt: string | null;
  readonly riderLocation: { readonly lat: number; readonly lng: number; readonly at: string } | null;
  /** QA-5: staff's decision on a failed delivery (`pickup`), else null. */
  readonly resolution: string | null;
  /** QA-5: a failed delivery waiting for staff (cancel, send again, pickup). */
  readonly needsAction: boolean;
  /** QA-5: why it can't go out yet, else null. */
  readonly dispatchBlock: DeliveryDispatchBlock | null;
}

export interface DeliveryBoard {
  /** Open deliveries, one per order, newest first. */
  readonly deliveries: readonly DeliveryBoardItem[];
  /** Ended in the last 12 hours, newest first. */
  readonly recent: readonly DeliveryBoardItem[];
}

function parseDriverRef(v: unknown): DeliveryDriverRef | null {
  if (!isRecord(v) || typeof v.id !== 'string') return null;
  return { id: v.id, name: s(v.name), phone: s(v.phone), vehicleType: sn(v.vehicleType) };
}

export function parseDeliveryBoardItem(v: unknown): DeliveryBoardItem | null {
  if (!isRecord(v) || typeof v.id !== 'string') return null;
  const o = isRecord(v.order) ? v.order : {};
  const status = s(v.status) || 'pending';
  const rider = isRecord(v.riderLocation) ? v.riderLocation : null;
  const riderPoint = point(rider);
  const zone = isRecord(v.zone) && typeof v.zone.id === 'string' ? { id: v.zone.id, name: s(v.zone.name) } : null;
  const band =
    isRecord(v.band) && typeof v.band.id === 'string'
      ? { id: v.band.id, maxKm: nn(v.band.maxKm) ?? 0 }
      : null;
  const needsAction = v.needsAction === true && status === 'failed';
  return {
    id: v.id,
    orderId: s(v.orderId) || s(o.id),
    status,
    stage: deliveryStage(status, needsAction),
    order: {
      id: s(o.id) || s(v.orderId),
      orderNumber: s(o.orderNumber),
      dailyNumber: nn(o.dailyNumber),
      status: s(o.status),
      orderType: s(o.orderType) || 'delivery',
      paymentStatus: s(o.paymentStatus),
      balanceDue: money(o.balanceDue),
      paymentMethod: sn(o.paymentMethod),
      createdAt: s(o.createdAt) || s(v.createdAt),
    },
    customerName: sn(v.customerName),
    customerPhone: sn(v.customerPhone),
    customerPhoneMasked: s(v.customerPhoneMasked),
    customerAddress: s(v.customerAddress),
    location: point(v.location),
    pinHidden: v.pinHidden === true,
    notes: sn(v.notes),
    deliveryFee: money(v.deliveryFee),
    feeTax: money(v.feeTax),
    zone,
    band,
    estimatedMinutes: nn(v.estimatedMinutes),
    etaFrom: sn(v.etaFrom),
    etaTo: sn(v.etaTo),
    driver: parseDriverRef(v.driver),
    assignedAt: sn(v.assignedAt),
    pickedUpAt: sn(v.pickedUpAt),
    deliveredAt: sn(v.deliveredAt),
    endedAt: sn(v.endedAt),
    failedReason: sn(v.failedReason),
    createdAt: s(v.createdAt),
    riderLinkActive: v.riderLinkActive === true,
    riderLinkExpiresAt: sn(v.riderLinkExpiresAt),
    riderLocation: riderPoint && rider ? { ...riderPoint, at: s(rider.at) } : null,
    resolution: sn(v.resolution),
    needsAction,
    dispatchBlock: dispatchBlockOf(v.dispatchBlock),
  };
}

/**
 * One ticket per order (brief §3.2): a legacy duplicate row shows once, the
 * most advanced, and is reported so the console can warn about it.
 */
export function dedupeByOrder(items: readonly DeliveryBoardItem[]): {
  readonly items: DeliveryBoardItem[];
  readonly duplicates: string[];
} {
  const byOrder = new Map<string, DeliveryBoardItem>();
  const duplicates: string[] = [];
  for (const item of items) {
    const key = item.orderId || item.id;
    const seen = byOrder.get(key);
    if (!seen) {
      byOrder.set(key, item);
      continue;
    }
    duplicates.push(key);
    if ((PROGRESS[item.status] ?? 0) > (PROGRESS[seen.status] ?? 0)) byOrder.set(key, item);
  }
  // Keep the server's order (newest first) for the survivors.
  const keep = new Set(byOrder.values());
  return { items: items.filter((i) => keep.has(i)), duplicates };
}

export function parseDeliveryBoard(raw: unknown): DeliveryBoard {
  const parse = (key: string) =>
    list(raw, key)
      .map(parseDeliveryBoardItem)
      .filter((x): x is DeliveryBoardItem => x !== null);
  return { deliveries: parse('deliveries'), recent: parse('recent') };
}

/** The board's tickets grouped into the five columns, with Done newest first. */
export function deliveryColumns(board: DeliveryBoard): Record<DeliveryStage, DeliveryBoardItem[]> {
  const out: Record<DeliveryStage, DeliveryBoardItem[]> = {
    needs_action: [],
    pending: [],
    assigned: [],
    picked_up: [],
    in_transit: [],
    done: [],
  };
  const live = dedupeByOrder(
    board.deliveries.filter((d) => d.needsAction || !isTerminalDeliveryStatus(d.status)),
  );
  const liveOrders = new Set(live.items.map((d) => d.orderId));
  for (const d of live.items) out[d.stage].push(d);
  const ended = [
    ...board.deliveries.filter((d) => !d.needsAction && isTerminalDeliveryStatus(d.status)),
    ...board.recent.filter((d) => !d.needsAction),
  ].filter((d) => !liveOrders.has(d.orderId));
  const doneSeen = new Set<string>();
  for (const d of ended.sort((a, b) => (b.endedAt ?? b.createdAt).localeCompare(a.endedAt ?? a.createdAt))) {
    if (doneSeen.has(d.id)) continue;
    doneSeen.add(d.id);
    out.done.push(d);
  }
  return out;
}

/** The one next step on a ticket (brief §3.1 footer); `assign` is MANAGER+. */
export type DeliveryNextAction = 'assign' | 'picked_up' | 'in_transit' | 'delivered';

export function nextDeliveryAction(status: string): DeliveryNextAction | null {
  switch (status) {
    case 'pending':
      return 'assign';
    case 'assigned':
      return 'picked_up';
    case 'picked_up':
      return 'in_transit';
    case 'in_transit':
      return 'delivered';
    default:
      return null;
  }
}

/** Whether "Mark failed" is offered: any open status the server lets move to failed. */
export function canFailDelivery(status: string): boolean {
  return (DELIVERY_TRANSITIONS[status as DeliveryStatus] ?? []).includes('failed');
}

export function canReassignDelivery(status: string): boolean {
  return (REASSIGNABLE_DELIVERY_STATUSES as readonly string[]).includes(status);
}

/** Minutes since an instant, floored at 0; null when unknown. */
export function minutesSinceIso(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((nowMs - t) / 60_000));
}

/** Brief D5: warning from 30 min since created, destructive from 45. */
export const DELIVERY_ELAPSED = { warnMin: 30, criticalMin: 45 } as const;

export function elapsedTone(minutes: number | null): 'normal' | 'warning' | 'critical' {
  if (minutes === null) return 'normal';
  if (minutes >= DELIVERY_ELAPSED.criticalMin) return 'critical';
  if (minutes >= DELIVERY_ELAPSED.warnMin) return 'warning';
  return 'normal';
}

// ── Drivers ────────────────────────────────────────────────────────────

export interface DeliveryDriver {
  readonly id: string;
  readonly name: string;
  /** E.164 (`+919876543210`). */
  readonly phone: string;
  readonly vehicleType: string | null;
  /** Server-derived (D3): available, busy or offline. */
  readonly status: 'available' | 'busy' | 'offline';
  readonly isActive: boolean;
  readonly createdAt: string;
}

export function parseDeliveryDriver(v: unknown): DeliveryDriver | null {
  if (!isRecord(v) || typeof v.id !== 'string') return null;
  const st = s(v.status);
  const isActive = v.isActive !== false;
  return {
    id: v.id,
    name: s(v.name),
    phone: s(v.phone),
    vehicleType: sn(v.vehicleType),
    status: !isActive ? 'offline' : st === 'busy' ? 'busy' : st === 'offline' ? 'offline' : 'available',
    isActive,
    createdAt: s(v.createdAt),
  };
}

export function parseDeliveryDrivers(raw: unknown): DeliveryDriver[] {
  return list(raw, 'drivers')
    .map(parseDeliveryDriver)
    .filter((x): x is DeliveryDriver => x !== null);
}

export interface DriverStats {
  readonly total: number;
  readonly active: number;
  readonly available: number;
  readonly busy: number;
  readonly offline: number;
}

export function driverStats(drivers: readonly DeliveryDriver[]): DriverStats {
  let active = 0;
  let available = 0;
  let busy = 0;
  let offline = 0;
  for (const d of drivers) {
    if (d.isActive) active += 1;
    if (d.status === 'available') available += 1;
    else if (d.status === 'busy') busy += 1;
    else offline += 1;
  }
  return { total: drivers.length, active, available, busy, offline };
}

/** `+919876543210` → `+91 98765 43210`; anything else as stored. */
export function formatDriverPhone(phone: string): string {
  const m = /^\+91(\d{5})(\d{5})$/.exec(phone);
  return m ? `+91 ${m[1]} ${m[2]}` : phone;
}

export const phoneLastFour = (phone: string): string => phone.replace(/\D/g, '').slice(-4);

// ── Zones ──────────────────────────────────────────────────────────────

export interface DeliveryZone {
  readonly id: string;
  readonly name: string;
  /** `[lat, lng]` outline (BE-DLV-04). */
  readonly polygon: readonly LatLng[];
  readonly deliveryFee: string;
  readonly minOrderAmount: string;
  readonly estimatedMinutes: number;
}

export function parseDeliveryZone(v: unknown): DeliveryZone | null {
  if (!isRecord(v) || typeof v.id !== 'string') return null;
  return {
    id: v.id,
    name: s(v.name),
    polygon: parseRing(v.polygon) ?? [],
    deliveryFee: money(v.deliveryFee),
    minOrderAmount: money(v.minOrderAmount),
    estimatedMinutes: nn(v.estimatedMinutes) ?? 0,
  };
}

export function parseDeliveryZones(raw: unknown): DeliveryZone[] {
  return list(raw, 'zones')
    .map(parseDeliveryZone)
    .filter((x): x is DeliveryZone => x !== null);
}

// ── Distance bands ─────────────────────────────────────────────────────

export interface DeliveryBand {
  readonly id: string;
  readonly maxKm: number;
  readonly fee: string;
  readonly minOrder: string;
  readonly extraMinutes: number;
}

export function parseDeliveryBand(v: unknown): DeliveryBand | null {
  if (!isRecord(v) || typeof v.id !== 'string') return null;
  return {
    id: v.id,
    maxKm: nn(v.maxKm) ?? 0,
    fee: money(v.fee),
    minOrder: money(v.minOrder),
    extraMinutes: nn(v.extraMinutes) ?? 0,
  };
}

export function parseDeliveryBands(raw: unknown): DeliveryBand[] {
  return list(raw, 'bands')
    .map(parseDeliveryBand)
    .filter((x): x is DeliveryBand => x !== null)
    .sort((a, b) => a.maxKm - b.maxKm);
}

// ── Rider link, test a point ───────────────────────────────────────────

export interface RiderLink {
  readonly url: string;
  readonly expiresAt: string;
}

export function parseRiderLink(raw: unknown): RiderLink {
  const r = isRecord(raw) ? raw : {};
  return { url: s(r.url), expiresAt: s(r.expiresAt) };
}

/** `GET delivery/fee` for a pin: the zone editor's "Test a point". */
export type DeliveryPointQuote =
  | { readonly available: false }
  | {
      readonly available: true;
      readonly zoneName: string | null;
      readonly bandMaxKm: number | null;
      readonly distanceKm: number | null;
      readonly deliveryFee: string;
      readonly minOrderAmount: string;
      readonly estimatedMinutes: number | null;
    };

export function parseDeliveryPointQuote(raw: unknown): DeliveryPointQuote {
  if (!isRecord(raw) || raw.available !== true) return { available: false };
  return {
    available: true,
    zoneName: sn(raw.zoneName),
    bandMaxKm: nn(raw.bandMaxKm),
    distanceKm: nn(raw.distanceKm),
    deliveryFee: money(raw.deliveryFee),
    minOrderAmount: money(raw.minOrderAmount),
    estimatedMinutes: nn(raw.estimatedMinutes),
  };
}
