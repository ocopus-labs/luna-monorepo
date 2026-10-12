import type { IncomingHttpHeaders } from 'http';
import { fromNodeHeaders } from 'better-auth/node';
import { DEVICE_SOCKET_SIGNING } from '@ocopus/domain';
import {
  deviceSessionHeaders,
  stripInternalDeviceHeaders,
  verifyDeviceSignatureInput,
  type DeviceAuthResolver,
  type RequestDevice,
} from 'src/lib/auth/device-auth';

/** The staff user a socket authenticated as, stored on `client.data.user`. */
export interface SocketUser {
  id: string;
  email?: string;
  name?: string;
  role?: string | null;
}

/** Minimal surface of a Better Auth instance's `api` this helper needs. */
export interface SessionResolver {
  getSession(opts: { headers: Headers }): Promise<{
    user?: SocketUser | null;
    session?: { id?: string; impersonatedBy?: string | null } | null;
  } | null>;
}

/**
 * Whether a support (impersonation) session is still open and in time. A
 * socket from a support session is anonymous unless this says yes: Better
 * Auth may have refreshed the session's own expiry long past the support
 * session's 30-60 minutes (platform-admin brief §9).
 */
export type SupportSessionCheck = (sessionId: string) => Promise<boolean>;

let supportSessionCheck: SupportSessionCheck | null = null;

/** Wired once at boot (AppModule) with a Prisma-backed check. */
export function setSupportSessionCheck(check: SupportSessionCheck | null) {
  supportSessionCheck = check;
}

let deviceResolver: DeviceAuthResolver | null = null;

/**
 * Wired once at boot (DeviceModule) with the device registry. Without it a
 * device token handshake is anonymous (fail closed).
 */
export function setSocketDeviceResolver(resolver: DeviceAuthResolver | null) {
  deviceResolver = resolver;
}

/**
 * What a native app sends as Socket.IO `auth` (TAURI-03, brief §3.3 step 4):
 * its bearer token plus a device signature over
 * `deviceSigningPayload({deviceId, timestamp, method: 'GET', path: '/socket.io'})`.
 */
export interface SocketDeviceAuth {
  token?: unknown;
  deviceId?: unknown;
  timestamp?: unknown;
  signature?: unknown;
}

/** Server-side only: what a device-authenticated socket keeps. */
export interface SocketDeviceState {
  device: RequestDevice;
  token: string;
}

async function lookupSession(
  api: SessionResolver,
  headers: Headers,
): Promise<SocketUser | null> {
  const session = await api.getSession({ headers });
  const user = session?.user;
  if (!user?.id) return null;
  const support = session?.session;
  if (support?.impersonatedBy) {
    if (!support.id || !supportSessionCheck) return null;
    if (!(await supportSessionCheck(support.id))) return null;
  }
  return user;
}

async function verifySocketDevice(
  auth: SocketDeviceAuth,
): Promise<RequestDevice | null> {
  if (!deviceResolver) return null;
  const result = await verifyDeviceSignatureInput(deviceResolver, {
    deviceId: auth.deviceId,
    timestamp: auth.timestamp,
    signature: auth.signature,
    method: DEVICE_SOCKET_SIGNING.method,
    path: DEVICE_SOCKET_SIGNING.path,
  });
  return result.ok && 'device' in result ? result.device : null;
}

/**
 * Resolve the staff Better Auth session from a socket.io handshake, the same
 * way the HTTP `AuthGuard` does (`auth.api.getSession` over the request's
 * cookies), or, for a native app, from `handshake.auth.token` together with
 * the device's signature (`deviceAuth`, TAURI-03).
 *
 * Global HTTP guards never see socket connections, so gateways must call this
 * themselves. Any failure resolves to `null` (treated as anonymous) rather than
 * throwing out of `handleConnection`.
 */
export async function resolveSocketUser(
  api: SessionResolver,
  headers: IncomingHttpHeaders | undefined,
  deviceAuth?: SocketDeviceAuth | null,
  state?: { deviceState?: SocketDeviceState },
): Promise<SocketUser | null> {
  try {
    if (
      deviceAuth &&
      typeof deviceAuth.token === 'string' &&
      deviceAuth.token
    ) {
      const device = await verifySocketDevice(deviceAuth);
      if (!device) return null;
      const user = await lookupSession(
        api,
        deviceSessionHeaders(deviceAuth.token, device.id),
      );
      if (user && state) {
        state.deviceState = { device, token: deviceAuth.token };
      }
      return user;
    }
    // A browser: its cookies, never a forged internal device stamp.
    const copy: IncomingHttpHeaders = { ...(headers ?? {}) };
    stripInternalDeviceHeaders(copy);
    return await lookupSession(api, fromNodeHeaders(copy));
  } catch {
    return null;
  }
}

/** What the gateways keep on `socket.data`. */
export interface SocketAuthData {
  user?: SocketUser | null;
  userPromise?: Promise<SocketUser | null>;
  /** Set for a native app socket (device-bound bearer session). */
  deviceState?: SocketDeviceState;
}

type HandshakeClient = {
  data: unknown;
  handshake?: { headers?: IncomingHttpHeaders; auth?: unknown };
};

function authOf(client: HandshakeClient): SocketDeviceAuth | null {
  const auth = client.handshake?.auth;
  return auth && typeof auth === 'object' ? (auth as SocketDeviceAuth) : null;
}

/** The registered device a socket authenticated with, if any. */
export function socketDevice(client: { data: unknown }): RequestDevice | null {
  return (client.data as SocketAuthData | null)?.deviceState?.device ?? null;
}

/** The room every socket of a device joins, so a revoke can drop them all. */
export const deviceRoom = (deviceId: string) => `device:${deviceId}`;

/**
 * Memoised per-socket session lookup.
 *
 * Nest binds message handlers on the same tick it calls `handleConnection`, so
 * a client that emits `join:business` straight from its `connect` callback can
 * reach the handler before an async `handleConnection` has finished resolving
 * the session. Both paths await this one promise, so the join sees the real
 * answer instead of a spurious "unauthenticated".
 */
export function getSocketUser(
  client: HandshakeClient,
  api: SessionResolver,
): Promise<SocketUser | null> {
  if (!client.data || typeof client.data !== 'object') {
    (client as { data: SocketAuthData }).data = {};
  }
  const data = client.data as SocketAuthData;
  if (data.userPromise === undefined) {
    data.userPromise = resolveSocketUser(
      api,
      client.handshake?.headers,
      authOf(client),
      data,
    ).then((user) => {
      data.user = user;
      return user;
    });
  }
  return data.userPromise;
}

/**
 * The socket's staff session as of NOW, re-resolved from the handshake
 * cookie (or, for a device socket, its token and the device's current
 * state). Use it on every privileged message (joining a business room):
 * the memoised {@link getSocketUser} answer is from connect time, so a
 * session revoked since (sign-out everywhere, ban, admin revoke, device
 * removed) would keep joining rooms over an open socket. Cheap: `getSession`
 * is cached and invalidated on session/user writes
 * (src/lib/auth/session-cache.ts).
 */
export async function currentSocketUser(
  client: HandshakeClient,
  api: SessionResolver,
): Promise<SocketUser | null> {
  // Let a still-running connect lookup finish first (same tick as the join).
  await getSocketUser(client, api);
  const data = client.data as SocketAuthData;
  let user: SocketUser | null = null;
  if (data.deviceState) {
    // The handshake signature was checked at connect (it is time-bound);
    // from then on the device must still be registered and not revoked.
    const { device, token } = data.deviceState;
    const record = deviceResolver
      ? await deviceResolver.findDevice(device.id).catch(() => null)
      : null;
    if (record && !record.revokedAt) {
      user = await lookupSession(
        api,
        deviceSessionHeaders(token, device.id),
      ).catch(() => null);
    }
  } else if (!authOf(client)?.token) {
    user = await resolveSocketUser(api, client.handshake?.headers);
  }
  data.user = user;
  return user;
}
