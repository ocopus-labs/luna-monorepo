/**
 * What this browser remembers for the guest host's customer hub (CX3,
 * consumer-pages-plan v2 §4.1, §5.2): the businesses it opened ("Your
 * places") and the orders it placed that are still moving (the live-order
 * pill). Device only, public business data plus tracking tokens, no contact
 * details; nothing here is sent anywhere. Pure functions over the storage
 * registry so the web and tests share them.
 */
import { forgetDeliverySpots } from './delivery';
import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';
import type { AccountOrder } from './model';

/** One business this browser opened. */
export interface GuestPlace {
  readonly slug: string;
  readonly name: string;
  readonly logo: string | null;
  /** Epoch ms of the latest visit. */
  readonly visitedAt: number;
}

/** "Your places" keeps the most recent dozen (plan §4.1). */
export const MAX_GUEST_PLACES = 12;

/** An order this browser placed, as last seen on its tracker. */
export interface GuestOrderRef {
  readonly token: string;
  readonly slug: string;
  readonly businessName: string;
  /** The number the guest knows ("42", or the order number). */
  readonly number: string;
  readonly status: string;
  readonly orderType: string;
  /** "Ready by" when the business gave one (ISO), else null. */
  readonly estimatedReadyAt: string | null;
  /** Epoch ms the order was placed. */
  readonly placedAt: number;
}

/** A tracked order is followed for a day at most (plan §5.2). */
export const GUEST_ORDER_TTL_MS = 24 * 60 * 60 * 1000;
/** At most this many tracked orders are kept. */
const MAX_GUEST_ORDERS = 10;

/** Statuses after which an order no longer moves. */
const CLOSED_STATUSES: ReadonlySet<string> = new Set(['completed', 'cancelled', 'refunded']);

export function isClosedOrderStatus(status: string): boolean {
  return CLOSED_STATUSES.has(status);
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/i;
const TOKEN = /^[A-Za-z0-9_-]{8,200}$/;

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() && v.length <= max ? v : null;

/** Storage is the browser's to tamper with: keep only well-formed entries. */
function asPlace(raw: unknown): GuestPlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const slug = text(r.slug, 100);
  const name = text(r.name, 200);
  if (!slug || !SLUG.test(slug) || !name) return null;
  const logo = text(r.logo, 2000);
  const visitedAt = typeof r.visitedAt === 'number' && Number.isFinite(r.visitedAt) ? r.visitedAt : 0;
  return { slug, name, logo: logo && /^https:\/\//.test(logo) ? logo : null, visitedAt };
}

function asOrder(raw: unknown): GuestOrderRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const token = text(r.token, 200);
  const slug = text(r.slug, 100);
  const businessName = text(r.businessName, 200);
  const number = text(r.number, 40);
  const status = text(r.status, 40);
  if (!token || !TOKEN.test(token) || !slug || !SLUG.test(slug) || !businessName || !number || !status) {
    return null;
  }
  const placedAt = typeof r.placedAt === 'number' && Number.isFinite(r.placedAt) ? r.placedAt : 0;
  return {
    token,
    slug,
    businessName,
    number,
    status,
    orderType: text(r.orderType, 40) ?? 'takeaway',
    estimatedReadyAt: text(r.estimatedReadyAt, 40),
    placedAt,
  };
}

// ── Places ──

/** The places this browser opened, newest first. */
export function readGuestPlaces(areas: StorageAreas, now: number = Date.now()): GuestPlace[] {
  const raw = readStored<unknown[]>(areas, STORAGE_KEYS.guestPlaces, undefined, now);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: GuestPlace[] = [];
  for (const item of raw) {
    const p = asPlace(item);
    if (!p || seen.has(p.slug)) continue;
    seen.add(p.slug);
    out.push(p);
  }
  return out.sort((a, b) => b.visitedAt - a.visitedAt).slice(0, MAX_GUEST_PLACES);
}

/** Record a visit to a business page (moves it to the top, refreshes its name and logo). */
export function rememberGuestPlace(
  areas: StorageAreas,
  place: { slug: string; name: string; logo: string | null },
  now: number = Date.now(),
): GuestPlace[] {
  const next = asPlace({ ...place, visitedAt: now });
  if (!next) return readGuestPlaces(areas, now);
  const list = [next, ...readGuestPlaces(areas, now).filter((p) => p.slug !== next.slug)].slice(
    0,
    MAX_GUEST_PLACES,
  );
  writeStored(areas, STORAGE_KEYS.guestPlaces, list, undefined, now);
  return list;
}

/** Remove one place from this browser's list. */
export function forgetGuestPlace(
  areas: StorageAreas,
  slug: string,
  now: number = Date.now(),
): GuestPlace[] {
  const list = readGuestPlaces(areas, now).filter((p) => p.slug !== slug);
  if (list.length) writeStored(areas, STORAGE_KEYS.guestPlaces, list, undefined, now);
  else removeStored(areas, STORAGE_KEYS.guestPlaces);
  return list;
}

// ── Orders ──

/** The orders this browser placed that are still moving, newest first. */
export function readGuestOrders(areas: StorageAreas, now: number = Date.now()): GuestOrderRef[] {
  const raw = readStored<unknown[]>(areas, STORAGE_KEYS.guestOrders, undefined, now);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: GuestOrderRef[] = [];
  for (const item of raw) {
    const o = asOrder(item);
    if (!o || seen.has(o.token)) continue;
    if (isClosedOrderStatus(o.status) || now - o.placedAt > GUEST_ORDER_TTL_MS) continue;
    seen.add(o.token);
    out.push(o);
  }
  return out.sort((a, b) => b.placedAt - a.placedAt);
}

/**
 * Record what the tracker shows for an order: added or updated, and dropped
 * once it closes (or is past the day it's followed for).
 */
export function rememberGuestOrder(
  areas: StorageAreas,
  order: GuestOrderRef,
  now: number = Date.now(),
): GuestOrderRef[] {
  const rest = readGuestOrders(areas, now).filter((o) => o.token !== order.token);
  const next = asOrder(order);
  const keep =
    next && !isClosedOrderStatus(next.status) && now - next.placedAt <= GUEST_ORDER_TTL_MS;
  const list = (keep ? [next, ...rest] : rest)
    .sort((a, b) => b.placedAt - a.placedAt)
    .slice(0, MAX_GUEST_ORDERS);
  if (list.length) writeStored(areas, STORAGE_KEYS.guestOrders, list, undefined, now);
  else removeStored(areas, STORAGE_KEYS.guestOrders);
  return list;
}

/** Stop following one order on this browser. */
export function forgetGuestOrder(
  areas: StorageAreas,
  token: string,
  now: number = Date.now(),
): GuestOrderRef[] {
  const list = readGuestOrders(areas, now).filter((o) => o.token !== token);
  if (list.length) writeStored(areas, STORAGE_KEYS.guestOrders, list, undefined, now);
  else removeStored(areas, STORAGE_KEYS.guestOrders);
  return list;
}

/** Stop following every order on this browser (customer sign-out: the tokens are credentials). */
export function forgetFollowedOrders(areas: StorageAreas): void {
  removeStored(areas, STORAGE_KEYS.guestOrders);
  removeStored(areas, STORAGE_KEYS.reviewAsked);
}

// ── Review sheet: asked once per order (CX9) ──

const REVIEW_ASKED_MAX = 50;

/** Has the review sheet already opened by itself for this order on this device? */
export function reviewAskedFor(areas: StorageAreas, orderId: string): boolean {
  const ids = readStored<unknown>(areas, STORAGE_KEYS.reviewAsked);
  return Array.isArray(ids) && ids.includes(orderId);
}

/** Remember that it did (order ids only; the newest 50). */
export function markReviewAskedFor(areas: StorageAreas, orderId: string): void {
  if (!orderId) return;
  const prior = readStored<unknown>(areas, STORAGE_KEYS.reviewAsked);
  const ids = Array.isArray(prior) ? prior.filter((t): t is string => typeof t === 'string' && t !== orderId) : [];
  writeStored(areas, STORAGE_KEYS.reviewAsked, [...ids, orderId].slice(-REVIEW_ASKED_MAX));
}

/** Forget everything the hub remembers on this browser (Account › Privacy, the hub). */
export function clearGuestHistory(areas: StorageAreas): void {
  removeStored(areas, STORAGE_KEYS.guestPlaces);
  removeStored(areas, STORAGE_KEYS.guestOrders);
  removeStored(areas, STORAGE_KEYS.reviewAsked);
  // CX7: the "Deliver to" addresses and pins this device kept.
  forgetDeliverySpots(areas);
}

// ── Live orders (device + account) ──

/** One order still moving, for the hub and the live-order pill. */
export interface LiveOrder {
  readonly token: string;
  readonly slug: string;
  readonly businessName: string;
  readonly businessLogo: string | null;
  readonly number: string;
  readonly status: string;
  readonly orderType: string;
  readonly estimatedReadyAt: string | null;
  readonly placedAt: number;
}

/**
 * The live orders to show: this browser's tracked orders plus, when signed
 * in, the account's (`me/orders?live=1`), one per tracking token. The
 * account's copy wins (it is fresher than the last tracker visit), and an
 * order the account says has closed drops out. Newest first.
 */
export function mergeLiveOrders(
  device: readonly GuestOrderRef[],
  account: readonly AccountOrder[] = [],
): LiveOrder[] {
  const byToken = new Map<string, LiveOrder>();
  for (const o of device) {
    byToken.set(o.token, { ...o, businessLogo: null });
  }
  for (const o of account) {
    if (!o.trackingToken || !o.restaurant) continue;
    const prior = byToken.get(o.trackingToken);
    if (isClosedOrderStatus(o.status)) {
      byToken.delete(o.trackingToken);
      continue;
    }
    byToken.set(o.trackingToken, {
      token: o.trackingToken,
      slug: o.restaurant.slug,
      businessName: o.restaurant.name,
      businessLogo: o.restaurant.logo ?? prior?.businessLogo ?? null,
      number: o.dailyNumber !== null ? String(o.dailyNumber) : o.orderNumber,
      status: o.status,
      orderType: o.orderType || prior?.orderType || 'takeaway',
      estimatedReadyAt: o.estimatedReadyAt ?? prior?.estimatedReadyAt ?? null,
      placedAt: Date.parse(o.createdAt) || prior?.placedAt || 0,
    });
  }
  return [...byToken.values()].sort((a, b) => b.placedAt - a.placedAt);
}
