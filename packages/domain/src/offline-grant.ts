/**
 * The offline grant (OFF-02b, offline-write-brief §6, BE-TAURI-04).
 *
 * One grant per **shared** device and business: a compact JWS (`EdDSA`,
 * Ed25519) the API signs and the device stores, listing which staff may
 * unlock that device offline with their device PIN and what each may do
 * there. The PIN itself never leaves the device; the server only records
 * *that* someone set one (`device_pin_users`) and never ships till-PIN
 * hashes.
 *
 * Shared by the API (issuing) and the clients (verifying, OFF-02c), so both
 * use the same claim shape, caps, canonical bytes and checks. Pure: no Node
 * `Buffer`, no DOM types; verification uses WebCrypto (`crypto.subtle`,
 * Ed25519) unless a verifier is passed in (native code may verify itself).
 *
 * A grant carries no secrets, no email or phone, no customer data and no
 * money totals: display names, roles, caps and limits only.
 */

import { base64UrlDecode, base64UrlEncode, canonicalJson, utf8Decode, utf8Encode } from './canonical';
import { DEVICE_LIMITS, DEVICE_MODES, type DeviceMode } from './devices';
import { STAFF_MAX_DISCOUNT_PERCENT } from './orders';
import { USER_ROLES } from './roles';

export const OFFLINE_GRANT_TYPE = 'offline-grant+v1';
export const OFFLINE_GRANT_ISSUER = 'luna';
export const OFFLINE_GRANT_ALG = 'EdDSA';

// ── Offline settings (`Restaurant.settings.offline`, section `offline`) ──

/** Tenders a device may take offline (brief §8.1); everything else is hidden. */
export const OFFLINE_TENDERS = ['cash', 'card_terminal', 'upi_unverified'] as const;
export type OfflineTender = (typeof OFFLINE_TENDERS)[number];

export const OFFLINE_TENDER_LABELS: Readonly<Record<OfflineTender, string>> = {
  cash: 'Cash',
  card_terminal: 'Card on a standalone terminal',
  upi_unverified: 'UPI (checked after sync)',
};

/**
 * The owner's offline settings (brief §6.4, §8.1, §9, §18.1). Amounts are in
 * the business currency's major unit (rupees), like order totals.
 * Percentages are of the order subtotal before tax, as the online discount
 * check (`STAFF_MAX_DISCOUNT_PERCENT`) measures them.
 */
export interface OfflineSettings {
  /** Off: no grant is issued, so devices stay read-only offline. */
  enabled: boolean;
  /** Grant lifetime: how long a device may keep selling without the internet. */
  windowHours: number;
  /** Cash + card terminal + UPI taken per device per offline period. */
  cashPerPeriod: number;
  /** Largest single UPI payment recorded as unverified. */
  upiPerTxn: number;
  /** Tenders allowed offline. */
  tenders: OfflineTender[];
  /**
   * Largest discount a manager may give or approve offline, % of the order.
   * Up to the STAFF 20 % no approval is involved at all.
   */
  approveMaxPct: number;
  /** Largest discount above 20 % a manager may give or approve on one order. */
  approveMaxPerOrder: number;
  /** Discounts above 20 % (given or approved) per device per offline period. */
  approvePerPeriod: number;
}

/** Defaults accepted by the user on 2026-10-14 (brief §18.1 items 8, 13, 17), in rupees. */
export const DEFAULT_OFFLINE_SETTINGS: Readonly<OfflineSettings> = Object.freeze({
  enabled: true,
  windowHours: 72,
  cashPerPeriod: 50_000,
  upiPerTxn: 10_000,
  tenders: [...OFFLINE_TENDERS],
  approveMaxPct: 50,
  approveMaxPerOrder: 2_000,
  approvePerPeriod: 10_000,
});

/** The currency the default caps are written in. */
export const OFFLINE_DEFAULTS_CURRENCY = 'INR';

/**
 * Defaults for a business in `currency`. The caps are rupee amounts, so a
 * business in another currency starts with offline **off** (the owner sets
 * caps that make sense in their currency, then turns it on) and without
 * unverified UPI, which is an Indian payment rail. Omitted currency = INR.
 */
export function defaultOfflineSettingsFor(currency?: string | null): OfflineSettings {
  const inr = !currency || currency.toUpperCase() === OFFLINE_DEFAULTS_CURRENCY;
  return {
    ...DEFAULT_OFFLINE_SETTINGS,
    enabled: inr,
    tenders: inr
      ? [...DEFAULT_OFFLINE_SETTINGS.tenders]
      : DEFAULT_OFFLINE_SETTINGS.tenders.filter((t) => t !== 'upi_unverified'),
  };
}

/** Inclusive bounds the API validates against (window: 24 h – 5 days, Tauri D4). */
export const OFFLINE_SETTINGS_BOUNDS = {
  windowHours: { min: 24, max: 120 },
  cashPerPeriod: { min: 0, max: 1_000_000 },
  upiPerTxn: { min: 0, max: 100_000 },
  approveMaxPct: { min: 0, max: 100 },
  approveMaxPerOrder: { min: 0, max: 100_000 },
  approvePerPeriod: { min: 0, max: 1_000_000 },
} as const satisfies Partial<Record<keyof OfflineSettings, { min: number; max: number }>>;

/**
 * `settings.offline` with every default filled in. A stored number outside
 * the bounds is clamped into them (never replaced by a possibly looser
 * default); a missing or non-numeric one takes the default for the business
 * currency. Amounts keep 2 decimals; the window whole hours.
 */
export function offlineSettingsOf(settings: unknown, currency?: string | null): OfflineSettings {
  const raw = (settings as { offline?: unknown } | null | undefined)?.offline;
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<
    Record<keyof OfflineSettings, unknown>
  >;
  const d = defaultOfflineSettingsFor(currency);
  const b = OFFLINE_SETTINGS_BOUNDS;
  const num = (v: unknown, dflt: number, r: { min: number; max: number }, int = false) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return dflt;
    const clamped = Math.min(r.max, Math.max(r.min, v));
    return int ? Math.floor(clamped) : Math.floor(clamped * 100) / 100;
  };
  const tenders = Array.isArray(s.tenders)
    ? OFFLINE_TENDERS.filter((t) => (s.tenders as unknown[]).includes(t))
    : [...d.tenders];
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : d.enabled,
    windowHours: num(s.windowHours, d.windowHours, b.windowHours, true),
    cashPerPeriod: num(s.cashPerPeriod, d.cashPerPeriod, b.cashPerPeriod),
    upiPerTxn: num(s.upiPerTxn, d.upiPerTxn, b.upiPerTxn),
    tenders,
    approveMaxPct: num(s.approveMaxPct, d.approveMaxPct, b.approveMaxPct),
    approveMaxPerOrder: num(s.approveMaxPerOrder, d.approveMaxPerOrder, b.approveMaxPerOrder),
    approvePerPeriod: num(s.approvePerPeriod, d.approvePerPeriod, b.approvePerPeriod),
  };
}

// ── Who may unlock offline, and what they may do ──────────────────────────

/**
 * Business roles that can appear in a grant (brief §6.2, §2.1): no ACCOUNTANT
 * (no till) and no SUPER_ADMIN (support never works offline).
 */
export const OFFLINE_GRANT_ROLES = [
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;
export type OfflineGrantRole = (typeof OFFLINE_GRANT_ROLES)[number];

export function isOfflineGrantRole(role: unknown): role is OfflineGrantRole {
  return typeof role === 'string' && (OFFLINE_GRANT_ROLES as readonly string[]).includes(role);
}

/**
 * What one person may do offline on this device (brief §6.2). Percentages
 * are of the order subtotal before tax; amounts in the business currency.
 */
export interface OfflineCaps {
  orders: boolean;
  voidAfterKot: boolean;
  /** Largest discount they may give on their own, % of the order. */
  discountPct: number;
  /**
   * Largest discount amount on one order when it is above the STAFF 20 %
   * (`limits.discountPctMax`); it also counts against
   * `limits.approvePerPeriod`. 0 = nothing above 20 %. Up to 20 % has no
   * amount cap (as online).
   */
  discountMaxAmount: number;
  tenders: OfflineTender[];
  /**
   * May approve someone else's discount or void with their device PIN (§9).
   * False when the owner set any approval limit to 0.
   */
  approveOffline: boolean;
  approveMaxPct: number;
  /** Per order, business currency major unit. */
  approveMaxAmount: number;
}

/**
 * Caps from the role and the business's offline settings. STAFF never get
 * approval (and void after KOT needs an approval) and stop at 20 %. MANAGER
 * and above may give or approve a discount above 20 % only within the
 * owner's limits (at most `approveMaxPct`, `approveMaxPerOrder` per order and
 * `approvePerPeriod` per device per period: brief §2.2 "within offline caps",
 * §9). Null for a role that gets no grant.
 */
export function offlineCapsFor(role: string, settings: OfflineSettings): OfflineCaps | null {
  if (!isOfflineGrantRole(role)) return null;
  const tenders = [...settings.tenders];
  if (role === USER_ROLES.STAFF) {
    return {
      orders: true,
      voidAfterKot: false,
      discountPct: STAFF_MAX_DISCOUNT_PERCENT,
      discountMaxAmount: 0,
      tenders,
      approveOffline: false,
      approveMaxPct: 0,
      approveMaxAmount: 0,
    };
  }
  const approveOffline =
    settings.approveMaxPct > 0 && settings.approveMaxPerOrder > 0 && settings.approvePerPeriod > 0;
  const aboveStaff = approveOffline && settings.approveMaxPct > STAFF_MAX_DISCOUNT_PERCENT;
  return {
    orders: true,
    voidAfterKot: true,
    discountPct: aboveStaff ? settings.approveMaxPct : STAFF_MAX_DISCOUNT_PERCENT,
    discountMaxAmount: aboveStaff
      ? Math.min(settings.approveMaxPerOrder, settings.approvePerPeriod)
      : 0,
    tenders,
    approveOffline,
    approveMaxPct: approveOffline ? settings.approveMaxPct : 0,
    approveMaxAmount: approveOffline ? settings.approveMaxPerOrder : 0,
  };
}

/** Per device, per offline period (brief §8.1, §9). */
export interface OfflineGrantLimits {
  /** ISO 4217 code the amounts are in. */
  currency: string;
  cashPerPeriod: number;
  upiPerTxn: number;
  /** Above this a STAFF discount needs a manager (online: 20 %). */
  discountPctMax: number;
  approveMaxPct: number;
  approveMaxPerOrder: number;
  approvePerPeriod: number;
  /**
   * CQ-3: the business wants cash in an open drawer (`cashDrawerRequired`).
   * Offline cash is never refused (the money is taken); the till warns that
   * cash taken with no drawer open is in no drawer's count
   * (`offlineCashDrawerWarning`). Absent on grants issued before CQ-3: read
   * it with `grantCashDrawerRequired` (absent = required, the default).
   */
  cashDrawerRequired?: boolean;
}

export function offlineGrantLimitsOf(
  settings: OfflineSettings,
  currency: string,
  cashDrawerRequired = true,
): OfflineGrantLimits {
  return {
    currency,
    cashPerPeriod: settings.cashPerPeriod,
    upiPerTxn: settings.upiPerTxn,
    discountPctMax: STAFF_MAX_DISCOUNT_PERCENT,
    approveMaxPct: settings.approveMaxPct,
    approveMaxPerOrder: settings.approveMaxPerOrder,
    approvePerPeriod: settings.approvePerPeriod,
    cashDrawerRequired,
  };
}

/** CQ-3: a grant's drawer rule; a grant from before CQ-3 says nothing = required. */
export function grantCashDrawerRequired(
  limits: Pick<OfflineGrantLimits, 'cashDrawerRequired'> | null | undefined,
): boolean {
  return limits?.cashDrawerRequired !== false;
}

/** One person who may unlock the device offline. Display name only. */
export interface OfflineGrantStaff {
  uid: string;
  name: string;
  role: OfflineGrantRole;
  caps: OfflineCaps;
}

/** The signed claims (brief §6.2). Times are Unix seconds, like JWT. */
export interface OfflineGrantClaims {
  iss: typeof OFFLINE_GRANT_ISSUER;
  typ: typeof OFFLINE_GRANT_TYPE;
  /** Grant id; offline commands cite it (`grantId`). */
  jti: string;
  /** Device id. */
  sub: string;
  /** Business id. */
  bid: string;
  iat: number;
  nbf: number;
  /** `iat` + the business's window. */
  exp: number;
  /** Server time at issue (ISO 8601), the device's clock anchor. */
  srv: string;
  /** `devices.series_code`, once assigned (§7.1); null until then. */
  deviceCode: string | null;
  tz: string;
  /** Financial year start month (1–12). */
  fyStart: number;
  menuRevision: number;
  taxVersion: number;
  staff: OfflineGrantStaff[];
  device: { mode: DeviceMode };
  limits: OfflineGrantLimits;
}

export interface OfflineGrantHeader {
  alg: typeof OFFLINE_GRANT_ALG;
  kid: string;
  typ: typeof OFFLINE_GRANT_TYPE;
}

/** A published verification key (`GET /devices/grant-keys`), JWK-shaped. */
export interface OfflineGrantPublicKey {
  kid: string;
  kty: 'OKP';
  crv: 'Ed25519';
  alg: typeof OFFLINE_GRANT_ALG;
  /** base64url raw 32-byte public key. */
  x: string;
}

/** A key id: short, URL- and header-safe. */
export const OFFLINE_GRANT_KID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** Upper bound on a grant token, so a hostile store can't feed a huge string. */
export const OFFLINE_GRANT_MAX_LENGTH = 64 * 1024;

/** People per device who may hold a device PIN (and so appear in its grant). */
export const OFFLINE_MAX_PIN_USERS_PER_DEVICE = 50;

/** How long issued grants are kept after they expire (replay looks them up, §3.6). */
export const OFFLINE_GRANT_RETENTION_DAYS = 30;

/** `encode(header).encode(claims)`: the bytes the signature covers. */
export function offlineGrantSigningInput(
  header: OfflineGrantHeader,
  claims: OfflineGrantClaims,
): string {
  return `${base64UrlEncode(utf8Encode(canonicalJson(header)))}.${base64UrlEncode(
    utf8Encode(canonicalJson(claims)),
  )}`;
}

export interface DecodedOfflineGrant {
  header: OfflineGrantHeader;
  claims: OfflineGrantClaims;
  /** The exact bytes that were signed (as text). */
  signingInput: string;
  signature: Uint8Array;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown, max = 200): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

function isCaps(v: unknown): v is OfflineCaps {
  return (
    isObj(v) &&
    typeof v.orders === 'boolean' &&
    typeof v.voidAfterKot === 'boolean' &&
    isNum(v.discountPct) &&
    isNum(v.discountMaxAmount) &&
    Array.isArray(v.tenders) &&
    v.tenders.every((t) => (OFFLINE_TENDERS as readonly unknown[]).includes(t)) &&
    typeof v.approveOffline === 'boolean' &&
    isNum(v.approveMaxPct) &&
    isNum(v.approveMaxAmount)
  );
}

/** The numeric limits a grant must carry. */
const LIMIT_NUMBERS = [
  'cashPerPeriod',
  'upiPerTxn',
  'discountPctMax',
  'approveMaxPct',
  'approveMaxPerOrder',
  'approvePerPeriod',
] as const satisfies ReadonlyArray<keyof OfflineGrantLimits>;

function isLimits(v: unknown): v is OfflineGrantLimits {
  return (
    isObj(v) &&
    isStr(v.currency, 8) &&
    LIMIT_NUMBERS.every((k) => isNum(v[k])) &&
    isOptionalBool(v.cashDrawerRequired)
  );
}

/** CQ-3: absent (a grant from before it) or a boolean. */
function isOptionalBool(v: unknown): boolean {
  return v === undefined || typeof v === 'boolean';
}

function isClaims(v: unknown): v is OfflineGrantClaims {
  if (!isObj(v)) return false;
  return (
    v.iss === OFFLINE_GRANT_ISSUER &&
    v.typ === OFFLINE_GRANT_TYPE &&
    isStr(v.jti) &&
    isStr(v.sub) &&
    isStr(v.bid) &&
    isInt(v.iat) &&
    isInt(v.nbf) &&
    isInt(v.exp) &&
    v.exp > v.iat &&
    isStr(v.srv, 40) &&
    (v.deviceCode === null || isStr(v.deviceCode, 2)) &&
    isStr(v.tz, 64) &&
    isInt(v.fyStart) &&
    isInt(v.menuRevision) &&
    isInt(v.taxVersion) &&
    Array.isArray(v.staff) &&
    v.staff.every(
      (s) =>
        isObj(s) && isStr(s.uid) && typeof s.name === 'string' && isOfflineGrantRole(s.role) && isCaps(s.caps),
    ) &&
    isObj(v.device) &&
    (DEVICE_MODES as readonly unknown[]).includes(v.device.mode) &&
    isLimits(v.limits)
  );
}

function parseJson(segment: string): unknown {
  const bytes = base64UrlDecode(segment);
  if (!bytes) return undefined;
  const text = utf8Decode(bytes);
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Split and shape-check a grant **without** verifying it. Null for anything
 * that isn't a well-formed grant. Never trust the result before
 * {@link verifyOfflineGrant}.
 */
export function decodeOfflineGrant(token: unknown): DecodedOfflineGrant | null {
  if (typeof token !== 'string' || token.length > OFFLINE_GRANT_MAX_LENGTH) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = parseJson(parts[0]);
  const claims = parseJson(parts[1]);
  const signature = base64UrlDecode(parts[2]);
  if (!signature || signature.length !== 64) return null;
  if (
    !isObj(header) ||
    header.alg !== OFFLINE_GRANT_ALG ||
    header.typ !== OFFLINE_GRANT_TYPE ||
    typeof header.kid !== 'string' ||
    !OFFLINE_GRANT_KID_RE.test(header.kid)
  ) {
    return null;
  }
  if (!isClaims(claims)) return null;
  return {
    header: header as unknown as OfflineGrantHeader,
    claims,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature,
  };
}

/** Checks an Ed25519 signature: `(rawPublicKey, signature, data) → valid`. */
export type Ed25519Verifier = (
  publicKey: Uint8Array,
  signature: Uint8Array,
  data: Uint8Array,
) => Promise<boolean>;

interface SubtleLike {
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: { name: 'Ed25519' },
    extractable: boolean,
    usages: string[],
  ): Promise<unknown>;
  verify(
    algorithm: { name: 'Ed25519' },
    key: unknown,
    signature: Uint8Array,
    data: Uint8Array,
  ): Promise<boolean>;
}

/** WebCrypto Ed25519 (Node 24, Chromium 137+, WebView2, Android WebView). */
export const webCryptoEd25519Verifier: Ed25519Verifier = async (publicKey, signature, data) => {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (!subtle) throw new Error('WebCrypto is not available');
  const key = await subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
  return subtle.verify({ name: 'Ed25519' }, key, signature, data);
};

export type OfflineGrantRefusal =
  | 'malformed'
  | 'unknown_key'
  | 'bad_signature'
  | 'not_yet_valid'
  | 'expired'
  | 'wrong_device'
  | 'wrong_business';

export type OfflineGrantVerification =
  | { ok: true; header: OfflineGrantHeader; claims: OfflineGrantClaims }
  | { ok: false; reason: OfflineGrantRefusal };

export interface VerifyOfflineGrantOptions {
  /** Milliseconds; the device passes `max(device clock, high-water mark)` (§6.4). */
  now: number;
  /** Refuse a grant issued to another device / business. */
  deviceId?: string;
  businessId?: string;
  /** Early-clock tolerance on `nbf` (default: the 5-minute device skew). Expiry is strict. */
  nbfToleranceMs?: number;
  verifier?: Ed25519Verifier;
}

/**
 * Verify a grant against pinned / published keys: shape, key id, Ed25519
 * signature over the exact signed bytes, then time and audience. Any edit to
 * the header, the claims (a later `exp`, an extra person, a higher cap) or
 * the signature fails.
 */
export async function verifyOfflineGrant(
  token: unknown,
  keys: readonly OfflineGrantPublicKey[],
  options: VerifyOfflineGrantOptions,
): Promise<OfflineGrantVerification> {
  const decoded = decodeOfflineGrant(token);
  if (!decoded) return { ok: false, reason: 'malformed' };
  const key = keys.find(
    (k) => k.kid === decoded.header.kid && k.kty === 'OKP' && k.crv === 'Ed25519',
  );
  const raw = key ? base64UrlDecode(key.x) : null;
  if (!raw || raw.length !== 32) return { ok: false, reason: 'unknown_key' };
  let valid = false;
  try {
    valid = await (options.verifier ?? webCryptoEd25519Verifier)(
      raw,
      decoded.signature,
      utf8Encode(decoded.signingInput),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'bad_signature' };
  const { claims } = decoded;
  const tolerance = options.nbfToleranceMs ?? DEVICE_LIMITS.signatureSkewMs;
  if (options.now + tolerance < claims.nbf * 1000) return { ok: false, reason: 'not_yet_valid' };
  if (options.now >= claims.exp * 1000) return { ok: false, reason: 'expired' };
  if (options.deviceId !== undefined && claims.sub !== options.deviceId) {
    return { ok: false, reason: 'wrong_device' };
  }
  if (options.businessId !== undefined && claims.bid !== options.businessId) {
    return { ok: false, reason: 'wrong_business' };
  }
  return { ok: true, header: decoded.header, claims };
}

/**
 * Letters a device code may start with (offline-write-brief §7.1): never `C`
 * or `D`, which mark credit and debit notes (`GST_SERIES_MARK`), and never
 * `H` (the LAN hub's outlet-wide call labels, §10.4), `I` or `O` (read as
 * 1 and 0 when called out).
 */
const DEVICE_CODE_LETTERS = 'ABEFGJKLMNPQRSTUVWXYZ';

/**
 * The next free device code for a business (OFF-04, §7.1): one letter while
 * any is free (`A`, `B`, `E`, …), then two (`AA`, `AB`, …). Letters only, so
 * the till's call labels (`A12`) never collide across tills. Never reused
 * (`devices.series_code` is unique per business and kept after a revoke).
 * Null when all are taken.
 */
export function nextDeviceCode(used: Iterable<string>): string | null {
  const taken = new Set([...used].map((c) => c.trim().toUpperCase()));
  for (const a of DEVICE_CODE_LETTERS) if (!taken.has(a)) return a;
  for (const a of DEVICE_CODE_LETTERS) {
    for (const b of DEVICE_CODE_LETTERS) if (!taken.has(a + b)) return a + b;
  }
  return null;
}

/** The person's entry in a verified grant, or null when they can't unlock offline. */
export function offlineGrantStaffEntry(
  claims: OfflineGrantClaims,
  userId: string,
): OfflineGrantStaff | null {
  return claims.staff.find((s) => s.uid === userId) ?? null;
}
