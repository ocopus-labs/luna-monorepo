import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { parseSetCookieHeader, setRequestCookie } from 'better-auth/cookies';
import type { PrismaClient } from '@prisma/client';
import { DEVICE_LIMITS, TWO_FACTOR_PENDING_HEADER } from '@ocopus/domain';
import {
  resolveBusinessMembership,
  type MembershipPrisma,
} from '../common/utils/business-membership.util';
import { nativeAppOrigins } from '../common/utils/frontend-url.util';
import {
  hasDeviceStamp,
  readDeviceEnrollment,
  readVerifiedDevice,
} from './device-auth';
import {
  TWO_FACTOR_CARRY_PATHS,
  deviceBinding,
  sealTwoFactor,
  twoFactorRequestHeaders,
} from './two-factor-carry';

/**
 * Device-bound bearer sessions for the native apps (BE-TAURI-02).
 *
 * Better Auth's stock `bearer()` plugin turns any `Authorization: Bearer`
 * into the session cookie. That would let a web cookie value, replayed as a
 * header from anywhere, act as a bearer token. This plugin does the same
 * conversion **only** when the request carries the trusted device stamp
 * (`device-auth.ts`, set after the device's signature verified) **and** the
 * token's session was created on that very device (`session.deviceId`).
 * Everything else is left exactly as it was: a browser request has no stamp,
 * so cookie auth is unchanged and the header is ignored as before.
 *
 * On responses to a stamped request that set the session cookie (sign-in,
 * 2FA verify), the token is returned in `set-auth-token` for the app to keep
 * in the OS keystore. A browser response never gets it. A personal device's
 * first sign-in also gets `x-ocopus-device-id`, the id it signs with next.
 *
 * Two-step verification works the same way (`two-factor-carry.ts`): the
 * pending-challenge cookie of a password step goes back to the device sealed
 * in `x-ocopus-two-factor`, and comes back on the code step as that header.
 */

/** Better Auth's pending second-factor cookie (twoFactor plugin). */
const TWO_FACTOR_COOKIE = 'two_factor';

export const DEVICE_ID_RESPONSE_HEADER = 'x-ocopus-device-id';

/** The device a session (by raw token) was created on. */
export type DeviceSessionLookup = (
  token: string,
) => Promise<{ deviceId: string | null } | null>;

function decode(token: string): string {
  if (!token.includes('%')) return token;
  try {
    return decodeURIComponent(token);
  } catch {
    return token;
  }
}

/**
 * The request headers Better Auth should see for a bearer request, or null
 * to leave the request untouched (no trusted device stamp, or not a bearer).
 *
 * With a stamp, the result never carries the original cookie or
 * authorization header; it carries the session cookie only when the token's
 * session was created on the stamped device. A signed token is required
 * (`<token>.<hmac>`); Better Auth verifies the HMAC when it reads the cookie.
 */
export async function deviceBearerHeaders(
  headers: Headers,
  cookieName: string,
  lookup: DeviceSessionLookup,
): Promise<Headers | null> {
  const deviceId = readVerifiedDevice(headers);
  if (!deviceId) return null; // browser or unverified: untouched
  const auth = headers.get('authorization') ?? '';
  if (auth.slice(0, 7).toLowerCase() !== 'bearer ') return null;
  const token = decode(auth.slice(7).trim());

  const out = new Headers();
  for (const [k, v] of headers.entries()) {
    if (k !== 'cookie' && k !== 'authorization') out.set(k, v);
  }
  const raw = token.split('.')[0];
  if (!raw || !token.includes('.')) return out;
  const session = await lookup(raw);
  if (!session || session.deviceId !== deviceId) return out;
  setRequestCookie(out, cookieName, token);
  return out;
}

export const deviceBearer = (lookup: DeviceSessionLookup): BetterAuthPlugin =>
  ({
    id: 'device-bearer',
    hooks: {
      before: [
        {
          matcher(context) {
            const h = context.request?.headers ?? context.headers;
            return Boolean(
              h?.get('authorization') || h?.get(TWO_FACTOR_PENDING_HEADER),
            );
          },
          handler: createAuthMiddleware(async (c) => {
            const headers = c.request?.headers ?? c.headers;
            if (!headers) return;
            // A device request authenticates by its bearer token only, never
            // by a cookie that happens to ride along.
            let out = await deviceBearerHeaders(
              headers,
              c.context.authCookies.sessionToken.name,
              lookup,
            );
            // The code step of a 2FA sign-in: the sealed pending challenge
            // becomes Better Auth's cookie again, for the same device only.
            if (c.path && TWO_FACTOR_CARRY_PATHS.has(c.path)) {
              const carried = twoFactorRequestHeaders(
                out ?? headers,
                headers,
                c.context.createAuthCookie(TWO_FACTOR_COOKIE).name,
                c.context.secret,
              );
              if (carried) out = carried;
            }
            if (!out) return;
            return { context: { headers: out } };
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

/**
 * The response half of {@link deviceBearer}: hands a device the session
 * token (`set-auth-token`), its new device id and the sealed pending second
 * factor. **Register it after every other plugin** (auth.config.ts): it must
 * see the response the other plugins' after hooks leave, e.g. the twoFactor
 * plugin swapping a password sign-in's session for a pending challenge.
 */
export const deviceBearerResponse = (): BetterAuthPlugin =>
  ({
    id: 'device-bearer-response',
    hooks: {
      after: [
        {
          matcher() {
            return true;
          },
          handler: createAuthMiddleware(async (ctx) => {
            const headers = ctx.request?.headers ?? ctx.headers;
            if (!hasDeviceStamp(headers)) return;
            // Access-Control-Expose-Headers is the CORS layer's job: it
            // exposes both on device-signed requests from a native origin
            // (cors-options.util.ts); setting it here per hook run clobbers.
            const setCookie = ctx.context.responseHeaders?.get('set-cookie');
            if (setCookie) {
              const cookies = parseSetCookieHeader(setCookie);
              const cookie = cookies.get(
                ctx.context.authCookies.sessionToken.name,
              );
              if (cookie?.value && cookie['max-age'] !== 0) {
                ctx.setHeader('set-auth-token', cookie.value);
              }
              // A password step that needs a second factor: hand the
              // pending challenge back sealed to this device.
              const pending = cookies.get(
                ctx.context.createAuthCookie(TWO_FACTOR_COOKIE).name,
              );
              const binding = deviceBinding(headers);
              if (pending?.value && pending['max-age'] !== 0 && binding) {
                ctx.setHeader(
                  TWO_FACTOR_PENDING_HEADER,
                  sealTwoFactor(
                    decode(pending.value),
                    binding,
                    ctx.context.secret,
                  ),
                );
              }
            }
            const created = ctx.context.newSession?.session as
              { deviceId?: string | null } | undefined;
            if (created?.deviceId) {
              ctx.setHeader(DEVICE_ID_RESPONSE_HEADER, created.deviceId);
            }
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;

/**
 * Better Auth trusted origins per request: the web origins always; the
 * native app origins (`NATIVE_APP_ORIGINS`) only for a request a device
 * signed (native-apps-brief §4.2: never cookie-trusted).
 */
export function trustedOriginsFor(
  base: readonly string[],
): (request?: Request) => string[] {
  return (request) => {
    if (!request || !hasDeviceStamp(request.headers)) return [...base];
    return [...base, ...nativeAppOrigins()];
  };
}

/** Refuse a sign-in on a device (Better Auth turns it into a 403 body). */
function refuseSignIn(
  code: 'DEVICE_SIGN_IN_FORBIDDEN' | 'DEVICE_LIMIT_REACHED',
) {
  return code === 'DEVICE_LIMIT_REACHED'
    ? new APIError('FORBIDDEN', {
        code: 'DEVICE_LIMIT_REACHED',
        message: `You have ${DEVICE_LIMITS.maxPersonalDevicesPerUser} devices signed in. Remove one in your account first.`,
      })
    : new APIError('FORBIDDEN', {
        code: 'DEVICE_SIGN_IN_FORBIDDEN',
        message: 'This account can’t sign in on this device.',
      });
}

type BindPrisma = Pick<
  PrismaClient,
  | 'device'
  | 'user'
  | 'businessUser'
  | 'restaurant'
  | 'franchise'
  | 'franchiseUser'
>;

export interface NewSession {
  userId: string;
  impersonatedBy?: string | null;
  [key: string]: unknown;
}

/**
 * `databaseHooks.session.create.before`: bind a session created on a device
 * to it. A browser sign-in (no device stamp) is returned untouched.
 *
 * - Shared device: the user must be an active member of the device's
 *   business (or reach it through the franchise), and it must not be revoked.
 * - Personal device: only its owner.
 * - Enrolment (`id = enroll`): registers the key as the user's personal
 *   device (reusing their live row for the same key), max 10 per user.
 * - Support (impersonation) sessions never bind to a device (brief §3.3.8).
 */
export function createDeviceSessionBinder(prisma: BindPrisma) {
  return async (
    session: NewSession,
    ctx: { headers?: Headers; request?: Request } | null | undefined,
  ): Promise<{ data: NewSession } | undefined> => {
    const headers = ctx?.request?.headers ?? ctx?.headers;
    const deviceId = readVerifiedDevice(headers);
    const enrollment = deviceId ? null : readDeviceEnrollment(headers);
    if (!deviceId && !enrollment) return undefined;
    if (session.impersonatedBy) throw refuseSignIn('DEVICE_SIGN_IN_FORBIDDEN');

    if (deviceId) {
      const device = await prisma.device.findUnique({
        where: { id: deviceId },
        select: {
          id: true,
          kind: true,
          restaurantId: true,
          userId: true,
          revokedAt: true,
        },
      });
      if (!device || device.revokedAt)
        throw refuseSignIn('DEVICE_SIGN_IN_FORBIDDEN');
      if (device.kind === 'personal') {
        if (device.userId !== session.userId)
          throw refuseSignIn('DEVICE_SIGN_IN_FORBIDDEN');
      } else {
        const membership = device.restaurantId
          ? await resolveBusinessMembership(
              prisma as unknown as MembershipPrisma,
              session.userId,
              device.restaurantId,
            )
          : null;
        if (!membership) throw refuseSignIn('DEVICE_SIGN_IN_FORBIDDEN');
      }
      return { data: { ...session, deviceId: device.id } };
    }

    const e = enrollment!;
    const now = new Date();
    const existing = await prisma.device.findFirst({
      where: {
        userId: session.userId,
        kind: 'personal',
        publicKey: e.publicKey,
        revokedAt: null,
      },
      select: { id: true },
    });
    if (existing) {
      await prisma.device.update({
        where: { id: existing.id },
        data: {
          lastSeenAt: now,
          ...(e.appVersion ? { appVersion: e.appVersion } : {}),
        },
      });
      return { data: { ...session, deviceId: existing.id } };
    }
    const live = await prisma.device.count({
      where: { userId: session.userId, kind: 'personal', revokedAt: null },
    });
    if (live >= DEVICE_LIMITS.maxPersonalDevicesPerUser) {
      throw refuseSignIn('DEVICE_LIMIT_REACHED');
    }
    const created = await prisma.device.create({
      data: {
        kind: 'personal',
        userId: session.userId,
        restaurantId: null,
        mode: null,
        name: e.name ?? defaultPersonalName(e.platform),
        platform: e.platform,
        publicKey: e.publicKey,
        keyAlgorithm: e.keyAlgorithm,
        appVersion: e.appVersion,
        registeredBy: session.userId,
        lastSeenAt: now,
      },
      select: { id: true },
    });
    return { data: { ...session, deviceId: created.id } };
  };
}

function defaultPersonalName(platform: string): string {
  if (platform === 'ios') return 'iPhone';
  if (platform === 'android') return 'Android phone';
  return 'Computer';
}
