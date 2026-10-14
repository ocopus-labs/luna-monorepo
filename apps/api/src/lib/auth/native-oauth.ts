import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { BetterAuthPlugin } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  getSessionFromCtx,
  signInSocial,
} from 'better-auth/api';
import {
  deleteSessionCookie,
  parseSetCookieHeader,
  setSessionCookie,
  toCookieOptions,
} from 'better-auth/cookies';
import * as z from 'zod';
import {
  NATIVE_AUTH_DEFAULT_SCHEMES,
  NATIVE_OAUTH_LIMITS,
  NATIVE_OAUTH_PATHS,
  NATIVE_OAUTH_PROVIDERS,
  isNativeCallbackUri,
  type NativeOAuthProvider,
} from '@ocopus/domain';
import { frontendOrigins } from '../common/utils/frontend-url.util';
import { CLIENT_IP_HEADER } from '../common/utils/client-ip.util';
import type { PlatformAuditEntry } from '../billing/platform-audit';
import { deviceBinding } from './two-factor-carry';

/**
 * Google sign-in for the native apps through the system browser (TAURI-07
 * shared design, native-apps-brief §4.3; flow and limits in
 * `@ocopus/domain` `native-auth.ts`).
 *
 *   app ──(device-signed) POST start {provider, S256 challenge, callback}──▶ API
 *   app opens begin?flow=… in Custom Tabs / the system browser
 *   browser ── begin ──▶ Google ──▶ /api/auth/callback/google (unchanged)
 *           ──▶ finish?flow=… : one-time code, browser session deleted
 *           ──▶ <callback>?code=…  (App Link or the app's scheme)
 *   app ──(device-signed) POST exchange {code, verifier}──▶ device-bound
 *         bearer session (`set-auth-token`, like every other sign-in)
 *
 * Guarantees:
 * - The session token never travels in a URL; only the one-time code does.
 * - The code is 256-bit random, stored as SHA-256 only, single use (an atomic
 *   consume: a replay finds nothing), valid {@link NATIVE_OAUTH_LIMITS}
 *   `codeTtlSeconds`, and bound to the device (or enrolling key) that started
 *   the flow **and** to its PKCE verifier. Any mismatch burns the code.
 * - `finish` only works in the browser that ran `begin` (a flow cookie) and
 *   only with a session created after the flow started, so it can't mint a
 *   code from an older web session in that browser.
 * - The exchange creates the session through Better Auth, so the ban check,
 *   the device binder (membership on a shared device, owner on a personal
 *   one, enrolment cap, no support sessions) and the session hooks all run.
 *   Google sign-in skips the second factor on the web too; this matches it.
 * - Starts and exchanges are rate-limited per device, codes issued and
 *   exchanges (both outcomes) are audited (PII-free).
 */

const FLOW_PREFIX = 'native-oauth-flow:';
const CODE_PREFIX = 'native-oauth-code:';
/** Binds `finish` to the browser that ran `begin`. */
export const NATIVE_FLOW_COOKIE = 'native_oauth_flow';

// ── Pure logic (unit-tested) ───────────────────────────────────────────

/** The slice of Better Auth's verification table the flow needs. */
export interface NativeOAuthStore {
  create(identifier: string, value: string, expiresAt: Date): Promise<void>;
  find(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
  /** Atomic read-and-delete; null when absent or expired. */
  consume(
    identifier: string,
  ): Promise<{ value: string; expiresAt: Date } | null>;
}

export interface NativeFlow {
  provider: NativeOAuthProvider;
  binding: string;
  challenge: string;
  redirectUri: string;
  createdAt: number;
}

interface CodeRecord {
  userId: string;
  binding: string;
  challenge: string;
  flowId: string;
  expiresAt: number;
}

export interface NativeCallbackAllowList {
  schemes: readonly string[];
  hosts: readonly string[];
}

/**
 * Where a native flow may return: `NATIVE_AUTH_SCHEMES` (default: the Tauri
 * scheme and the Android applicationIds) and `https://<host>/auth/callback`
 * App Links on the web app's hosts (`FRONTEND_URL`) plus
 * `NATIVE_APP_LINK_HOSTS`.
 */
export function nativeCallbackAllowList(
  env: Record<string, string | undefined> = process.env,
): NativeCallbackAllowList {
  const list = (raw: string | undefined) =>
    (raw ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  const schemes = env.NATIVE_AUTH_SCHEMES
    ? list(env.NATIVE_AUTH_SCHEMES)
    : [...NATIVE_AUTH_DEFAULT_SCHEMES];
  const hosts = new Set(list(env.NATIVE_APP_LINK_HOSTS));
  for (const origin of frontendOrigins()) {
    try {
      const url = new URL(origin);
      if (url.protocol === 'https:') hosts.add(url.hostname.toLowerCase());
    } catch {
      /* not an origin */
    }
  }
  return { schemes, hosts: [...hosts] };
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** RFC 7636 `S256`: base64url(SHA-256(verifier)). */
export function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

const VERIFIER_RE = /^[A-Za-z0-9\-._~]+$/;
const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/;
const ID_RE = /^[A-Za-z0-9\-_]{20,64}$/;

export function isVerifier(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length >= NATIVE_OAUTH_LIMITS.verifierMinLength &&
    v.length <= NATIVE_OAUTH_LIMITS.verifierMaxLength &&
    VERIFIER_RE.test(v)
  );
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function parse<T>(raw: string | undefined | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export type StartResult =
  | { ok: true; flowId: string }
  | { ok: false; code: 'NATIVE_SIGN_IN_REDIRECT_INVALID' };

export async function startFlow(
  store: NativeOAuthStore,
  input: {
    binding: string;
    provider: NativeOAuthProvider;
    codeChallenge: string;
    redirectUri: string;
  },
  allowed: NativeCallbackAllowList,
  now: number = Date.now(),
): Promise<StartResult> {
  if (!isNativeCallbackUri(input.redirectUri, allowed)) {
    return { ok: false, code: 'NATIVE_SIGN_IN_REDIRECT_INVALID' };
  }
  const flowId = randomBytes(24).toString('base64url');
  const flow: NativeFlow = {
    provider: input.provider,
    binding: input.binding,
    challenge: input.codeChallenge,
    redirectUri: input.redirectUri,
    createdAt: now,
  };
  await store.create(
    FLOW_PREFIX + flowId,
    JSON.stringify(flow),
    new Date(now + NATIVE_OAUTH_LIMITS.flowTtlSeconds * 1000),
  );
  return { ok: true, flowId };
}

/** The flow, without using it up (the browser `begin` step). */
export async function readFlow(
  store: NativeOAuthStore,
  flowId: unknown,
  now: number = Date.now(),
): Promise<NativeFlow | null> {
  if (typeof flowId !== 'string' || !ID_RE.test(flowId)) return null;
  const row = await store.find(FLOW_PREFIX + flowId);
  if (!row || row.expiresAt.getTime() <= now) return null;
  return parse<NativeFlow>(row.value);
}

/** The flow, used up (the browser `finish` step: one callback per flow). */
export async function takeFlow(
  store: NativeOAuthStore,
  flowId: unknown,
  now: number = Date.now(),
): Promise<NativeFlow | null> {
  if (typeof flowId !== 'string' || !ID_RE.test(flowId)) return null;
  const row = await store.consume(FLOW_PREFIX + flowId);
  if (!row || row.expiresAt.getTime() <= now) return null;
  return parse<NativeFlow>(row.value);
}

/** Clock skew allowed between the flow start and the session it accepts. */
const SESSION_SKEW_MS = 2_000;

/** What `finish` reads from the browser's fresh session. */
interface BrowserSignIn {
  user: { id: string };
  session: {
    token: string;
    createdAt: Date | string;
    impersonatedBy?: string | null;
  };
}

export interface BrowserSession {
  userId: string;
  createdAt: Date | string | number;
  impersonatedBy?: string | null;
}

export type IssueResult =
  | { ok: true; code: string }
  | { ok: false; reason: 'stale_session' | 'support_session' };

/**
 * Mint the one-time code for the session the browser just signed in with.
 * Only a session created after the flow started counts (a browser already
 * signed in to the web can't hand its older session to an app).
 */
export async function issueCode(
  store: NativeOAuthStore,
  flowId: string,
  flow: NativeFlow,
  session: BrowserSession,
  now: number = Date.now(),
): Promise<IssueResult> {
  if (session.impersonatedBy) return { ok: false, reason: 'support_session' };
  const created = new Date(session.createdAt).getTime();
  if (!Number.isFinite(created) || created < flow.createdAt - SESSION_SKEW_MS) {
    return { ok: false, reason: 'stale_session' };
  }
  const code = randomBytes(32).toString('base64url');
  const expiresAt = now + NATIVE_OAUTH_LIMITS.codeTtlSeconds * 1000;
  const record: CodeRecord = {
    userId: session.userId,
    binding: flow.binding,
    challenge: flow.challenge,
    flowId,
    expiresAt,
  };
  await store.create(
    CODE_PREFIX + sha256Hex(code),
    JSON.stringify(record),
    new Date(expiresAt),
  );
  return { ok: true, code };
}

export type RedeemResult =
  | { ok: true; userId: string; flowId: string }
  | {
      ok: false;
      reason: 'malformed' | 'unknown' | 'expired' | 'device' | 'verifier';
      userId?: string;
    };

/**
 * Use the code up and check it. The code is consumed before anything is
 * compared, so a wrong verifier or another device burns it: there is never
 * a second try with the same code.
 */
export async function redeemCode(
  store: NativeOAuthStore,
  input: { code: unknown; codeVerifier: unknown; binding: string },
  now: number = Date.now(),
): Promise<RedeemResult> {
  const { code, codeVerifier, binding } = input;
  if (typeof code !== 'string' || !/^[A-Za-z0-9\-_]{43}$/.test(code)) {
    return { ok: false, reason: 'malformed' };
  }
  const row = await store.consume(CODE_PREFIX + sha256Hex(code));
  const record = parse<CodeRecord>(row?.value);
  if (!row || !record) return { ok: false, reason: 'unknown' };
  if (record.expiresAt <= now || row.expiresAt.getTime() <= now) {
    return { ok: false, reason: 'expired', userId: record.userId };
  }
  if (!safeEqual(record.binding, binding)) {
    return { ok: false, reason: 'device', userId: record.userId };
  }
  if (
    !isVerifier(codeVerifier) ||
    !safeEqual(s256(codeVerifier), record.challenge)
  ) {
    return { ok: false, reason: 'verifier', userId: record.userId };
  }
  return { ok: true, userId: record.userId, flowId: record.flowId };
}

/**
 * A fixed-window counter per key (per process). Defence in depth on top of
 * the plugin's Better Auth rate-limit rule (per IP, production): the codes
 * are unguessable anyway, this stops one device from hammering the routes.
 */
export function createWindowLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    /** True when the call is allowed (and counts it). */
    take(key: string, now: number = Date.now()): boolean {
      if (hits.size > 10_000) {
        for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      }
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        hits.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      if (entry.count >= limit) return false;
      entry.count += 1;
      return true;
    },
  };
}

// ── The Better Auth plugin ─────────────────────────────────────────────

export interface NativeOAuthOptions {
  /** Writes a platform audit row (PII-free). Failures are logged, never thrown. */
  audit?: (entry: PlatformAuditEntry) => Promise<void>;
  allowList?: () => NativeCallbackAllowList;
}

type StoreCtx = {
  context: {
    internalAdapter: {
      createVerificationValue(data: {
        identifier: string;
        value: string;
        expiresAt: Date;
      }): Promise<unknown>;
      findVerificationValue(
        identifier: string,
      ): Promise<{ value: string; expiresAt: Date } | null>;
      consumeVerificationValue(
        identifier: string,
      ): Promise<{ value: string; expiresAt: Date } | null>;
    };
  };
};

function storeFor(ctx: StoreCtx): NativeOAuthStore {
  const a = ctx.context.internalAdapter;
  return {
    async create(identifier, value, expiresAt) {
      await a.createVerificationValue({ identifier, value, expiresAt });
    },
    find: (identifier) => a.findVerificationValue(identifier),
    consume: (identifier) => a.consumeVerificationValue(identifier),
  };
}

const invalid = () =>
  new APIError('UNAUTHORIZED', {
    code: 'NATIVE_SIGN_IN_INVALID',
    message: 'That sign-in didn’t finish. Start again from the app.',
  });

const deviceRequired = () =>
  new APIError('FORBIDDEN', {
    code: 'NATIVE_SIGN_IN_DEVICE_REQUIRED',
    message: 'Sign in from the app.',
  });

const limited = () =>
  new APIError('TOO_MANY_REQUESTS', {
    code: 'NATIVE_SIGN_IN_RATE_LIMITED',
    message: 'Too many sign-in attempts. Wait a minute and try again.',
  });

/** A small page for a browser that reached an expired or unknown flow. */
function deadEndPage(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign-in link expired</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;line-height:1.5"><h1 style="font-size:1.25rem">This sign-in link has expired</h1><p>Close this tab, go back to the app and tap “Continue with Google” again.</p></body></html>`;
  return new Response(html, {
    status: 400,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function withQuery(uri: string, params: Record<string, string>): string {
  return `${uri}?${new URLSearchParams(params).toString()}`;
}

/** OAuth error codes we pass back to the app (anything else is `failed`). */
function appErrorCode(raw: unknown): string {
  return raw === 'access_denied' ? 'access_denied' : 'failed';
}

const startBody = z.object({
  provider: z.enum(NATIVE_OAUTH_PROVIDERS),
  codeChallenge: z.string().regex(CHALLENGE_RE),
  redirectUri: z.string().max(200),
});

const exchangeBody = z.object({
  code: z.string().max(100),
  codeVerifier: z.string().max(200),
});

export const nativeOAuth = (options: NativeOAuthOptions = {}) => {
  const allowList = options.allowList ?? (() => nativeCallbackAllowList());
  const starts = createWindowLimiter(
    NATIVE_OAUTH_LIMITS.startsPerMinute,
    60_000,
  );
  const exchanges = createWindowLimiter(
    NATIVE_OAUTH_LIMITS.exchangesPerMinute,
    60_000,
  );

  async function audit(
    entry: PlatformAuditEntry,
    logger: { error: (...args: unknown[]) => void },
  ) {
    if (!options.audit) return;
    try {
      await options.audit(entry);
    } catch (error) {
      logger.error('native sign-in audit failed', error);
    }
  }

  const requestMeta = (headers: Headers | undefined) => ({
    // The trust-proxy-resolved address our own middleware sets (main.ts).
    ip: headers?.get(CLIENT_IP_HEADER) ?? null,
    userAgent: headers?.get('user-agent')?.slice(0, 256) ?? null,
  });

  return {
    id: 'ocopus-native-oauth',
    endpoints: {
      nativeOAuthStart: createAuthEndpoint(
        NATIVE_OAUTH_PATHS.start,
        { method: 'POST', body: startBody },
        async (ctx) => {
          const binding = deviceBinding(ctx.request?.headers ?? ctx.headers);
          if (!binding) throw deviceRequired();
          if (!starts.take(binding)) throw limited();
          const result = await startFlow(
            storeFor(ctx as unknown as StoreCtx),
            { binding, ...ctx.body },
            allowList(),
          );
          if (result.ok === false) {
            throw new APIError('BAD_REQUEST', {
              code: 'NATIVE_SIGN_IN_REDIRECT_INVALID',
              message: 'This app can’t return to that address.',
            });
          }
          return ctx.json({
            url: withQuery(
              `${ctx.context.baseURL}${NATIVE_OAUTH_PATHS.begin}`,
              { flow: result.flowId },
            ),
          });
        },
      ),

      nativeOAuthBegin: createAuthEndpoint(
        NATIVE_OAUTH_PATHS.begin,
        { method: 'GET', query: z.object({ flow: z.string().max(100) }) },
        async (ctx) => {
          const flowId = ctx.query.flow;
          const flow = await readFlow(
            storeFor(ctx as unknown as StoreCtx),
            flowId,
          );
          if (!flow) return deadEndPage();
          const finish = `${ctx.context.baseURL}${NATIVE_OAUTH_PATHS.finish}`;
          // Better Auth's own social sign-in, with the flow as its callback.
          const started = await signInSocial()({
            ...ctx,
            method: 'POST',
            body: {
              provider: flow.provider,
              callbackURL: withQuery(finish, { flow: flowId }),
              errorCallbackURL: withQuery(finish, {
                flow: flowId,
                failed: '1',
              }),
              disableRedirect: true,
            },
            asResponse: false,
            returnHeaders: true,
            headers: ctx.headers,
          } as never);
          const { headers, response } = started as unknown as {
            headers: Headers;
            response: { url?: string };
          };
          for (const raw of headers.getSetCookie()) {
            parseSetCookieHeader(raw).forEach((attrs, name) => {
              ctx.setCookie(name, attrs.value, toCookieOptions(attrs));
            });
          }
          const cookie = ctx.context.createAuthCookie(NATIVE_FLOW_COOKIE, {
            maxAge: NATIVE_OAUTH_LIMITS.flowTtlSeconds,
          });
          ctx.setCookie(cookie.name, flowId, {
            ...cookie.attributes,
            httpOnly: true,
            sameSite: 'lax',
          });
          if (!response?.url) return deadEndPage();
          throw ctx.redirect(response.url);
        },
      ),

      nativeOAuthFinish: createAuthEndpoint(
        NATIVE_OAUTH_PATHS.finish,
        {
          method: 'GET',
          query: z.object({
            flow: z.string().max(100),
            failed: z.string().max(8).optional(),
            error: z.string().max(200).optional(),
          }),
        },
        async (ctx) => {
          const store = storeFor(ctx as unknown as StoreCtx);
          const flowId = ctx.query.flow;
          const cookie = ctx.context.createAuthCookie(NATIVE_FLOW_COOKIE);
          const browserFlow = ctx.getCookie(cookie.name);
          // Only the browser that ran `begin` may finish the flow.
          if (!browserFlow || !safeEqual(browserFlow, flowId)) {
            return deadEndPage();
          }
          const flow = await takeFlow(store, flowId);
          ctx.setCookie(cookie.name, '', { ...cookie.attributes, maxAge: 0 });
          if (!flow) return deadEndPage();
          const meta = requestMeta(ctx.headers);

          if (ctx.query.failed || ctx.query.error) {
            throw ctx.redirect(
              withQuery(flow.redirectUri, {
                error: appErrorCode(ctx.query.error),
              }),
            );
          }
          const session = (await getSessionFromCtx(ctx).catch(
            () => null,
          )) as BrowserSignIn | null;
          if (!session) {
            throw ctx.redirect(
              withQuery(flow.redirectUri, { error: 'failed' }),
            );
          }
          const issued = await issueCode(store, flowId, flow, {
            userId: session.user.id,
            createdAt: session.session.createdAt,
            impersonatedBy: session.session.impersonatedBy,
          });
          // The browser session only carried the Google sign-in; the app
          // gets its own, device-bound one. Don't leave it behind.
          if (!session.session.impersonatedBy) {
            await ctx.context.internalAdapter
              .deleteSession(session.session.token)
              .catch(() => undefined);
            deleteSessionCookie(ctx);
          }
          if (issued.ok === false) {
            await audit(
              {
                actorUserId: session.user.id,
                action: 'auth.native_sign_in_rejected',
                targetType: 'user',
                targetId: session.user.id,
                reason: issued.reason,
                after: { provider: flow.provider, step: 'finish' },
                ...meta,
              },
              ctx.context.logger,
            );
            throw ctx.redirect(
              withQuery(flow.redirectUri, { error: 'failed' }),
            );
          }
          await audit(
            {
              actorUserId: session.user.id,
              action: 'auth.native_sign_in_code_issued',
              targetType: 'user',
              targetId: session.user.id,
              after: {
                provider: flow.provider,
                device: flow.binding.startsWith('device:')
                  ? flow.binding.slice('device:'.length)
                  : 'enrolling',
              },
              ...meta,
            },
            ctx.context.logger,
          );
          throw ctx.redirect(
            withQuery(flow.redirectUri, { code: issued.code }),
          );
        },
      ),

      nativeOAuthExchange: createAuthEndpoint(
        NATIVE_OAUTH_PATHS.exchange,
        { method: 'POST', body: exchangeBody },
        async (ctx) => {
          const headers = ctx.request?.headers ?? ctx.headers;
          const binding = deviceBinding(headers);
          if (!binding) throw deviceRequired();
          if (!exchanges.take(binding)) throw limited();
          const meta = requestMeta(headers);
          const result = await redeemCode(
            storeFor(ctx as unknown as StoreCtx),
            { ...ctx.body, binding },
          );
          if (result.ok === false) {
            await audit(
              {
                actorUserId: result.userId ?? null,
                action: 'auth.native_sign_in_rejected',
                targetType: 'user',
                targetId: result.userId ?? null,
                reason: result.reason,
                after: { step: 'exchange' },
                ...meta,
              },
              ctx.context.logger,
            );
            throw invalid();
          }
          const user = await ctx.context.internalAdapter.findUserById(
            result.userId,
          );
          if (!user) throw invalid();
          // Through Better Auth: the ban check and the device binder run here.
          const session = await ctx.context.internalAdapter.createSession(
            user.id,
          );
          if (!session) throw invalid();
          await setSessionCookie(ctx, { session, user });
          const deviceId =
            (session as { deviceId?: string | null }).deviceId ?? null;
          await audit(
            {
              actorUserId: user.id,
              action: 'auth.native_sign_in',
              targetType: 'device',
              targetId: deviceId,
              after: { method: 'google', session: session.id },
              ...meta,
            },
            ctx.context.logger,
          );
          const u = user as {
            id: string;
            email: string;
            name: string;
            image?: string | null;
            emailVerified: boolean;
            role?: string | null;
            twoFactorEnabled?: boolean | null;
          };
          return ctx.json({
            user: {
              id: u.id,
              email: u.email,
              name: u.name,
              image: u.image ?? null,
              emailVerified: u.emailVerified,
              role: u.role ?? null,
              twoFactorEnabled: u.twoFactorEnabled ?? false,
            },
          });
        },
      ),
    },
    rateLimit: [
      {
        pathMatcher: (path: string) => path.startsWith('/native/oauth/'),
        window: 60,
        max: 20,
      },
    ],
  } satisfies BetterAuthPlugin;
};
