import type { IncomingHttpHeaders } from 'http';
import { fromNodeHeaders } from 'better-auth/node';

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

/**
 * Resolve the staff Better Auth session from a socket.io handshake, the same
 * way the HTTP `AuthGuard` does (`auth.api.getSession` over the request's
 * cookies / authorization header).
 *
 * Global HTTP guards never see socket connections, so gateways must call this
 * themselves. Any failure resolves to `null` (treated as anonymous) rather than
 * throwing out of `handleConnection`.
 */
export async function resolveSocketUser(
  api: SessionResolver,
  headers: IncomingHttpHeaders | undefined,
): Promise<SocketUser | null> {
  try {
    const session = await api.getSession({
      headers: fromNodeHeaders(headers ?? {}),
    });
    const user = session?.user;
    if (!user?.id) return null;
    const support = session?.session;
    if (support?.impersonatedBy) {
      if (!support.id || !supportSessionCheck) return null;
      if (!(await supportSessionCheck(support.id))) return null;
    }
    return user;
  } catch {
    return null;
  }
}

/** What the gateways keep on `socket.data`. */
export interface SocketAuthData {
  user?: SocketUser | null;
  userPromise?: Promise<SocketUser | null>;
}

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
  client: {
    data: unknown;
    handshake?: { headers?: IncomingHttpHeaders };
  },
  api: SessionResolver,
): Promise<SocketUser | null> {
  if (!client.data || typeof client.data !== 'object') {
    (client as { data: SocketAuthData }).data = {};
  }
  const data = client.data as SocketAuthData;
  if (data.userPromise === undefined) {
    data.userPromise = resolveSocketUser(api, client.handshake?.headers).then(
      (user) => {
        data.user = user;
        return user;
      },
    );
  }
  return data.userPromise;
}

/**
 * The socket's staff session as of NOW, re-resolved from the handshake
 * cookie. Use it on every privileged message (joining a business room):
 * the memoised {@link getSocketUser} answer is from connect time, so a
 * session revoked since (sign-out everywhere, ban, admin revoke) would keep
 * joining rooms over an open socket. Cheap: `getSession` is cached and
 * invalidated on session/user writes (src/lib/auth/session-cache.ts).
 */
export async function currentSocketUser(
  client: {
    data: unknown;
    handshake?: { headers?: IncomingHttpHeaders };
  },
  api: SessionResolver,
): Promise<SocketUser | null> {
  // Let a still-running connect lookup finish first (same tick as the join).
  await getSocketUser(client, api);
  const user = await resolveSocketUser(api, client.handshake?.headers);
  (client.data as SocketAuthData).user = user;
  return user;
}
