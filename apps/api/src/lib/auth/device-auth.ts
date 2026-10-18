import {
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingHttpHeaders } from 'http';
import {
  DEVICE_ENROLL_ID,
  DEVICE_HEADERS,
  DEVICE_KEY_ALGORITHMS,
  DEVICE_LIMITS,
  DEVICE_PLATFORMS,
  deviceSigningPayload,
  type DeviceKeyAlgorithm,
  type DeviceKind,
  type DevicePlatform,
} from '@ocopus/domain';

/**
 * Device authentication (TAURI-03, tauri-offline-brief §3.3 step 2, §5.2).
 *
 * A registered device signs every request with its private key:
 * `x-ocopus-device` (id), `x-ocopus-device-ts` (ms) and `x-ocopus-device-sig`
 * (base64url over `deviceSigningPayload`). {@link createDeviceAuthMiddleware}
 * verifies that before anything else sees the request and, on success,
 * stamps an **internal** header ({@link DEVICE_VERIFIED_HEADER}) carrying the
 * device id and an HMAC under a per-process random key. Only that stamp
 * makes the device bearer plugin (`device-bearer.ts`) honour an
 * `Authorization: Bearer` token, and only for a session created on that
 * same device. A client can't forge the stamp (it never leaves the process,
 * and the middleware strips any incoming copy), so:
 *
 * - a browser keeps cookie auth exactly as before (no device headers);
 * - a web cookie value replayed as a bearer token is ignored (its session
 *   has no device);
 * - a token lifted off a device is useless without that device's key.
 *
 * A personal phone that has no device id yet signs with `id = enroll` and
 * sends its public key (`x-ocopus-device-key`); a sign-in on such a request
 * registers it to the signing-in user (`device-session.ts`).
 */

/** Internal: the verified device id + HMAC. Never accepted from a client. */
export const DEVICE_VERIFIED_HEADER = 'x-ocopus-internal-device';
/** Internal: a verified personal-enrolment request (key, platform, name). */
export const DEVICE_ENROLL_HEADER = 'x-ocopus-internal-device-enroll';

const INTERNAL_HEADERS = [DEVICE_VERIFIED_HEADER, DEVICE_ENROLL_HEADER];

/** Per-process: the stamp is made and read inside one process only. */
const TAG_KEY = randomBytes(32);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function tag(value: string): string {
  return createHmac('sha256', TAG_KEY).update(value).digest('base64url');
}

function tagMatches(value: string, mac: string): boolean {
  const expected = Buffer.from(tag(value));
  const actual = Buffer.from(mac);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// ── Keys and signatures ─────────────────────────────────────────────────

export function isDeviceKeyAlgorithm(v: unknown): v is DeviceKeyAlgorithm {
  return (
    typeof v === 'string' &&
    (DEVICE_KEY_ALGORITHMS as readonly string[]).includes(v)
  );
}

export function isDevicePlatform(v: unknown): v is DevicePlatform {
  return (
    typeof v === 'string' && (DEVICE_PLATFORMS as readonly string[]).includes(v)
  );
}

/**
 * A base64 SPKI DER public key of the stated algorithm, or null. Ed25519 for
 * Tauri and Android Keystore; P-256 for the iOS Secure Enclave.
 */
export function parseDevicePublicKey(
  algorithm: unknown,
  base64: unknown,
): KeyObject | null {
  if (!isDeviceKeyAlgorithm(algorithm) || typeof base64 !== 'string') {
    return null;
  }
  if (base64.length < 40 || base64.length > 400) return null;
  try {
    const key = createPublicKey({
      key: Buffer.from(base64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (algorithm === 'ed25519') {
      return key.asymmetricKeyType === 'ed25519' ? key : null;
    }
    return key.asymmetricKeyType === 'ec' &&
      key.asymmetricKeyDetails?.namedCurve === 'prime256v1'
      ? key
      : null;
  } catch {
    return null;
  }
}

/**
 * Parsed stored keys (perf PR 2): `createPublicKey` on every signed request
 * was measurable CPU. Keyed by the algorithm and the exact stored key text,
 * so a re-keyed device simply gets a new entry; bounded.
 */
const parsedKeys = new Map<string, KeyObject | null>();
const PARSED_KEYS_MAX = 10_000;

export function parsedDeviceKey(
  algorithm: unknown,
  base64: unknown,
): KeyObject | null {
  if (typeof algorithm !== 'string' || typeof base64 !== 'string') {
    return parseDevicePublicKey(algorithm, base64);
  }
  const k = `${algorithm}:${base64}`;
  if (parsedKeys.has(k)) return parsedKeys.get(k) ?? null;
  const key = parseDevicePublicKey(algorithm, base64);
  if (parsedKeys.size >= PARSED_KEYS_MAX) parsedKeys.clear();
  parsedKeys.set(k, key);
  return key;
}

/** The canonical base64 SPKI form we store (whitespace and padding normalised). */
export function canonicalPublicKey(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

/**
 * Verify a base64url signature. P-256 accepts both the raw `r||s` form
 * WebCrypto produces (64 bytes) and DER (Android/iOS native APIs).
 */
export function verifyDeviceSignature(
  key: KeyObject,
  algorithm: DeviceKeyAlgorithm,
  payload: string,
  signature: unknown,
): boolean {
  if (typeof signature !== 'string' || signature.length === 0) return false;
  if (signature.length > 200) return false;
  try {
    const sig = Buffer.from(signature, 'base64url');
    if (sig.length === 0) return false;
    const data = Buffer.from(payload, 'utf8');
    if (algorithm === 'ed25519') return verify(null, data, key, sig);
    return verify(
      'sha256',
      data,
      { key, dsaEncoding: sig.length === 64 ? 'ieee-p1363' : 'der' },
      sig,
    );
  } catch {
    return false;
  }
}

export function timestampFresh(raw: unknown, now: number): boolean {
  if (typeof raw !== 'string' && typeof raw !== 'number') return false;
  const ts = Number(raw);
  if (!Number.isSafeInteger(ts)) return false;
  return Math.abs(now - ts) <= DEVICE_LIMITS.signatureSkewMs;
}

// ── Request verification ───────────────────────────────────────────────

/** What the verifier needs to know about a registered device. */
export interface DeviceAuthRecord {
  id: string;
  restaurantId: string | null;
  userId: string | null;
  kind: string;
  mode: string | null;
  publicKey: string;
  keyAlgorithm: string;
  revokedAt: Date | null;
  wipeRequestedAt: Date | null;
}

/** Looks a device up by id (any business: the id is the identity). */
export interface DeviceAuthResolver {
  findDevice(id: string): Promise<DeviceAuthRecord | null>;
}

/** The verified device on a request (`req.ocopusDevice`, `socket.data.device`). */
export interface RequestDevice {
  id: string;
  restaurantId: string | null;
  userId: string | null;
  kind: DeviceKind;
  mode: string | null;
}

/** A verified personal-enrolment request. */
export interface DeviceEnrollment {
  keyAlgorithm: DeviceKeyAlgorithm;
  publicKey: string;
  platform: DevicePlatform;
  name: string | null;
  appVersion: string | null;
}

export interface DeviceSignatureInput {
  deviceId: unknown;
  timestamp: unknown;
  signature: unknown;
  method: string;
  path: string;
  /** Enrolment only: `<algorithm>:<base64 SPKI>`. */
  key?: unknown;
  platform?: unknown;
  name?: unknown;
  appVersion?: unknown;
}

export type DeviceVerification =
  | { ok: true; device: RequestDevice }
  | { ok: true; enrollment: DeviceEnrollment }
  | { ok: false; code: 'DEVICE_SIGNATURE_INVALID' }
  | { ok: false; code: 'DEVICE_REVOKED'; wipe: boolean };

const INVALID = { ok: false, code: 'DEVICE_SIGNATURE_INVALID' } as const;

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  let s = v;
  try {
    s = decodeURIComponent(v);
  } catch {
    /* keep raw */
  }
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
}

/**
 * Check one signed request (HTTP or socket handshake). A revoked device is
 * reported as revoked only after its signature verifies, so revocation state
 * never leaks to someone who merely knows a device id.
 */
export async function verifyDeviceSignatureInput(
  resolver: DeviceAuthResolver,
  input: DeviceSignatureInput,
  now: number = Date.now(),
): Promise<DeviceVerification> {
  const { deviceId, timestamp, signature } = input;
  if (typeof deviceId !== 'string') return INVALID;
  if (!timestampFresh(timestamp, now)) return INVALID;
  const payload = (id: string) =>
    deviceSigningPayload({
      deviceId: id,
      timestamp: String(timestamp),
      method: input.method,
      path: input.path,
    });

  if (deviceId === DEVICE_ENROLL_ID) {
    if (typeof input.key !== 'string') return INVALID;
    const sep = input.key.indexOf(':');
    if (sep < 0) return INVALID;
    const algorithm = input.key.slice(0, sep);
    const key = parseDevicePublicKey(algorithm, input.key.slice(sep + 1));
    if (!key || !isDeviceKeyAlgorithm(algorithm)) return INVALID;
    if (!isDevicePlatform(input.platform)) return INVALID;
    if (
      !verifyDeviceSignature(
        key,
        algorithm,
        payload(DEVICE_ENROLL_ID),
        signature,
      )
    ) {
      return INVALID;
    }
    return {
      ok: true,
      enrollment: {
        keyAlgorithm: algorithm,
        publicKey: canonicalPublicKey(key),
        platform: input.platform,
        name: cleanText(input.name, DEVICE_LIMITS.nameMaxLength),
        appVersion: cleanText(input.appVersion, 32),
      },
    };
  }

  if (!UUID_RE.test(deviceId)) return INVALID;
  const device = await resolver.findDevice(deviceId);
  if (!device || !isDeviceKeyAlgorithm(device.keyAlgorithm)) return INVALID;
  const key = parsedDeviceKey(device.keyAlgorithm, device.publicKey);
  if (!key) return INVALID;
  if (
    !verifyDeviceSignature(
      key,
      device.keyAlgorithm,
      payload(device.id),
      signature,
    )
  ) {
    return INVALID;
  }
  if (device.revokedAt) {
    return {
      ok: false,
      code: 'DEVICE_REVOKED',
      wipe: !!device.wipeRequestedAt,
    };
  }
  return {
    ok: true,
    device: {
      id: device.id,
      restaurantId: device.restaurantId,
      userId: device.userId,
      kind: device.kind === 'personal' ? 'personal' : 'shared',
      mode: device.mode,
    },
  };
}

// ── The internal stamp ─────────────────────────────────────────────────

export function deviceVerifiedStamp(deviceId: string): string {
  return `${deviceId}.${tag(`device:${deviceId}`)}`;
}

export function deviceEnrollStamp(enrollment: DeviceEnrollment): string {
  const body = Buffer.from(JSON.stringify(enrollment)).toString('base64url');
  return `${body}.${tag(`enroll:${body}`)}`;
}

type HeaderSource =
  | Headers
  | IncomingHttpHeaders
  | Record<string, string | string[] | undefined>
  | null
  | undefined;

function headerValue(headers: HeaderSource, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name);
  }
  const raw = (headers as IncomingHttpHeaders)[name];
  if (Array.isArray(raw)) return raw.length === 1 ? raw[0] : null;
  return typeof raw === 'string' ? raw : null;
}

/** The device id a trusted stamp on these headers vouches for, else null. */
export function readVerifiedDevice(headers: HeaderSource): string | null {
  const v = headerValue(headers, DEVICE_VERIFIED_HEADER);
  if (!v) return null;
  const dot = v.lastIndexOf('.');
  if (dot <= 0) return null;
  const id = v.slice(0, dot);
  return tagMatches(`device:${id}`, v.slice(dot + 1)) ? id : null;
}

/** The enrolment a trusted stamp on these headers vouches for, else null. */
export function readDeviceEnrollment(
  headers: HeaderSource,
): DeviceEnrollment | null {
  const v = headerValue(headers, DEVICE_ENROLL_HEADER);
  if (!v) return null;
  const dot = v.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = v.slice(0, dot);
  if (!tagMatches(`enroll:${body}`, v.slice(dot + 1))) return null;
  try {
    return JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as DeviceEnrollment;
  } catch {
    return null;
  }
}

/** Whether these headers carry any trusted device stamp. */
export function hasDeviceStamp(headers: HeaderSource): boolean {
  return !!readVerifiedDevice(headers) || !!readDeviceEnrollment(headers);
}

/** Drop any client-supplied copy of the internal headers (Node headers). */
export function stripInternalDeviceHeaders(
  headers: IncomingHttpHeaders | undefined,
): void {
  if (!headers) return;
  for (const h of INTERNAL_HEADERS) delete headers[h];
}

/** Headers that authenticate a device-bound session in-process (sockets). */
export function deviceSessionHeaders(token: string, deviceId: string): Headers {
  return new Headers({
    authorization: `Bearer ${token}`,
    [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(deviceId),
  });
}

// ── Express middleware ─────────────────────────────────────────────────

/** `req.ocopusDevice`, set by the middleware for a verified device. */
export function requestDevice(req: unknown): RequestDevice | null {
  return (req as { ocopusDevice?: RequestDevice } | null)?.ocopusDevice ?? null;
}

function refuse(
  res: Response,
  result: Exclude<DeviceVerification, { ok: true }>,
) {
  const revoked = result.code === 'DEVICE_REVOKED';
  res.status(401).json({
    statusCode: 401,
    message: [
      revoked
        ? 'This device was removed from the business. Pair it again to use it.'
        : 'The device signature is missing, out of date or does not match.',
    ],
    error: 'Unauthorized',
    code: result.code,
    ...(revoked ? { details: { wipe: result.wipe } } : {}),
  });
}

/**
 * Verifies device-signed requests (any path) before Better Auth and the API
 * see them. Requests without `x-ocopus-device-sig` (every browser request)
 * pass through untouched apart from losing any forged internal header.
 */
export function createDeviceAuthMiddleware(resolver: DeviceAuthResolver) {
  return (req: Request, res: Response, next: NextFunction): void => {
    stripInternalDeviceHeaders(req.headers);
    (req as { ocopusDevice?: RequestDevice }).ocopusDevice = undefined;
    const signature = headerValue(req.headers, DEVICE_HEADERS.signature);
    if (!signature || req.method === 'OPTIONS') return next();

    const path = (req.originalUrl ?? req.url ?? '/').split('?')[0] || '/';
    verifyDeviceSignatureInput(resolver, {
      deviceId: headerValue(req.headers, DEVICE_HEADERS.id),
      timestamp: headerValue(req.headers, DEVICE_HEADERS.timestamp),
      signature,
      method: req.method,
      path,
      key: headerValue(req.headers, DEVICE_HEADERS.key),
      platform: headerValue(req.headers, DEVICE_HEADERS.platform),
      name: headerValue(req.headers, DEVICE_HEADERS.name),
      appVersion: headerValue(req.headers, DEVICE_HEADERS.appVersion),
    })
      .then((result) => {
        if ('code' in result) return refuse(res, result);
        if ('device' in result) {
          req.headers[DEVICE_VERIFIED_HEADER] = deviceVerifiedStamp(
            result.device.id,
          );
          (req as { ocopusDevice?: RequestDevice }).ocopusDevice =
            result.device;
        } else {
          req.headers[DEVICE_ENROLL_HEADER] = deviceEnrollStamp(
            result.enrollment,
          );
        }
        next();
      })
      .catch(() => {
        // Fail closed: a signed request is never let through unchecked.
        res.status(503).json({
          statusCode: 503,
          message: ["Couldn't check the device. Try again in a moment."],
          error: 'Service Unavailable',
          code: 'UNAUTHENTICATED',
        });
      });
  };
}
