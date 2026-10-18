import type { PushPlatform } from '@ocopus/domain/browser';

/**
 * Native push registration (native-apps-brief §6.6, NAT-02): the state
 * machine the Android (and later iOS) app runs around the OS push token.
 *
 *   permission → token → `PUT /push/subscriptions` → turn the current
 *   business on (`PUT /business/:id/push/subscriptions/:sid`, role defaults)
 *
 * It re-registers when the token changes, the app version changes, a
 * different user signs in, or a day has passed; and unregisters on sign-out
 * (`DELETE /push/subscriptions/:id` first, then the local state goes).
 *
 * Framework- and plugin-agnostic: the shell passes a {@link NativePushPlatform}
 * over `@capacitor/push-notifications` and a {@link NativePushBackend} over
 * the client-core endpoint functions. It never throws: a failure is a status,
 * because push is a nudge and must never break sign-in or navigation.
 *
 * The permission prompt is shown only when the caller asks (`prompt: true`,
 * "at a useful moment", never on first launch) and at most once per device.
 * The OS token itself is never stored, only its SHA-256.
 */

export type NativePushChannel = 'fcm' | 'apns';
export type PushPermission = 'granted' | 'denied' | 'prompt';

export interface NativePushPlatform {
  checkPermission(): Promise<PushPermission>;
  requestPermission(): Promise<PushPermission>;
  /** Registers with FCM/APNs and resolves with the current token. */
  getToken(): Promise<string>;
}

export interface NativePushRegisterInput {
  channel: NativePushChannel;
  token: string;
  deviceLabel: string;
  platform: PushPlatform;
  appVersion: string;
  deviceId?: string;
}

export interface NativePushBackend {
  config(): Promise<{ enabled: boolean; channels: Partial<Record<string, boolean>> }>;
  register(input: NativePushRegisterInput): Promise<{ id: string }>;
  enableBusiness(businessId: string, subscriptionId: string): Promise<void>;
  unregister(subscriptionId: string): Promise<void>;
}

/** What this device remembers between launches (device-scoped storage). */
export interface NativePushState {
  subscriptionId: string;
  userId: string;
  /** SHA-256 (hex) of the OS token: compared, never sent anywhere. */
  tokenHash: string;
  appVersion: string;
  registeredAt: number;
  /** Businesses this registration turned on, so a later "off" isn't undone. */
  businesses: string[];
}

export interface NativePushStateStore {
  get(): Promise<NativePushState | null>;
  set(state: NativePushState): Promise<void>;
  clear(): Promise<void>;
}

export interface PromptMemory {
  asked(): Promise<boolean>;
  markAsked(): Promise<void>;
}

export type NativePushStatus =
  /** The server has no credentials for this channel: show nothing. */
  | 'unavailable'
  /** Not asked yet; waiting for a useful moment. */
  | 'prompt'
  | 'denied'
  | 'registered'
  /** Something failed (offline, 5xx); the next sync tries again. */
  | 'error';

export interface NativePushContext {
  userId: string;
  /** The business on screen: turned on for this device the first time. */
  businessId?: string | null;
  /** Ask for permission now if it hasn't been asked on this device. */
  prompt?: boolean;
}

export const NATIVE_PUSH_REFRESH_MS = 24 * 60 * 60 * 1000;
export const NATIVE_PUSH_SIGN_OUT_TIMEOUT_MS = 3000;

export type RegistrationReason = 'new' | 'user' | 'token' | 'app-version' | 'daily';

/** Why this device must (re-)register, or null when the server already has it. */
export function registrationReason(
  prev: NativePushState | null,
  next: { userId: string; tokenHash: string; appVersion: string },
  now: number,
): RegistrationReason | null {
  if (!prev) return 'new';
  if (prev.userId !== next.userId) return 'user';
  if (prev.tokenHash !== next.tokenHash) return 'token';
  if (prev.appVersion !== next.appVersion) return 'app-version';
  if (now - prev.registeredAt >= NATIVE_PUSH_REFRESH_MS) return 'daily';
  return null;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface NativePushRegistrationOptions {
  channel: NativePushChannel;
  platform: NativePushPlatform;
  backend: NativePushBackend;
  store: NativePushStateStore;
  prompts: PromptMemory;
  devicePlatform: PushPlatform;
  deviceLabel: () => Promise<string>;
  appVersion: () => Promise<string>;
  deviceId?: () => Promise<string | null>;
  now?: () => number;
  hash?: (text: string) => Promise<string>;
}

export interface NativePushRegistration {
  /** On start, sign-in, business change, app resume. */
  sync(ctx: NativePushContext): Promise<NativePushStatus>;
  /** The OS rotated the token (the plugin's `registration` event). */
  tokenChanged(token: string, ctx: NativePushContext): Promise<NativePushStatus>;
  /** Sign-out / identity switch / device unregister: server first, then local. */
  signOut(): Promise<void>;
  status(): NativePushStatus | null;
}

export function createNativePushRegistration(
  opts: NativePushRegistrationOptions,
): NativePushRegistration {
  const now = opts.now ?? Date.now;
  const hash = opts.hash ?? sha256Hex;
  let last: NativePushStatus | null = null;
  // Perf PR 4 (perf-plan §2.1.2): after one full check this session (server
  // config, permission, token), a navigation whose stored registration still
  // matches (same user, app version, within the day, business turned on)
  // costs no request and no token round trip. A rotated token arrives as
  // `tokenChanged`, which always runs the full check.
  let checkedThisSession = false;
  // One run at a time: start-up, a token refresh and a navigation can race.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  async function permission(ctx: NativePushContext): Promise<PushPermission> {
    let perm = await opts.platform.checkPermission();
    if (perm === 'prompt' && ctx.prompt && !(await opts.prompts.asked())) {
      await opts.prompts.markAsked();
      perm = await opts.platform.requestPermission();
    }
    return perm;
  }

  /** The stored registration already covers `ctx` (after a full check this session). */
  async function stillRegistered(ctx: NativePushContext): Promise<boolean> {
    if (!checkedThisSession) return false;
    const prev = await opts.store.get();
    if (!prev || prev.userId !== ctx.userId) return false;
    if (now() - prev.registeredAt >= NATIVE_PUSH_REFRESH_MS) return false;
    if (ctx.businessId && !prev.businesses.includes(ctx.businessId)) return false;
    if (prev.appVersion !== (await opts.appVersion())) return false;
    // The person may have turned notifications off in Android settings.
    return (await opts.platform.checkPermission()) === 'granted';
  }

  async function register(ctx: NativePushContext, knownToken?: string): Promise<NativePushStatus> {
    if (knownToken === undefined && (await stillRegistered(ctx))) return 'registered';
    const config = await opts.backend.config();
    if (!config.enabled || !config.channels[opts.channel]) return 'unavailable';
    const perm = await permission(ctx);
    if (perm !== 'granted') return perm;

    const token = knownToken ?? (await opts.platform.getToken());
    const [tokenHash, appVersion] = await Promise.all([hash(token), opts.appVersion()]);
    const prev = await opts.store.get();
    let state = prev;
    const reason = registrationReason(prev, { userId: ctx.userId, tokenHash, appVersion }, now());
    if (reason) {
      const deviceId = (await opts.deviceId?.()) ?? undefined;
      const saved = await opts.backend.register({
        channel: opts.channel,
        token,
        deviceLabel: (await opts.deviceLabel()).slice(0, 60),
        platform: opts.devicePlatform,
        appVersion,
        ...(deviceId ? { deviceId } : {}),
      });
      const keep = prev && prev.subscriptionId === saved.id && prev.userId === ctx.userId;
      state = {
        subscriptionId: saved.id,
        userId: ctx.userId,
        tokenHash,
        appVersion,
        registeredAt: now(),
        businesses: keep ? prev.businesses : [],
      };
      await opts.store.set(state);
    }
    if (state && ctx.businessId && !state.businesses.includes(ctx.businessId)) {
      await opts.backend.enableBusiness(ctx.businessId, state.subscriptionId);
      state = { ...state, businesses: [...state.businesses, ctx.businessId] };
      await opts.store.set(state);
    }
    checkedThisSession = true;
    return 'registered';
  }

  const guarded = (fn: () => Promise<NativePushStatus>) =>
    serial(async () => {
      try {
        last = await fn();
      } catch {
        last = 'error';
      }
      return last;
    });

  return {
    sync: (ctx) => guarded(() => register(ctx)),
    tokenChanged: (token, ctx) => guarded(() => register(ctx, token)),
    signOut: () =>
      serial(async () => {
        const prev = await opts.store.get().catch(() => null);
        if (prev) {
          // Best effort, 3 s (pwa-brief §6.9): offline, the server prunes the
          // row later (the transfer rule, or a dead-token answer).
          await Promise.race([
            opts.backend.unregister(prev.subscriptionId).catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, NATIVE_PUSH_SIGN_OUT_TIMEOUT_MS)),
          ]);
        }
        await opts.store.clear().catch(() => undefined);
        last = null;
        checkedThisSession = false;
      }),
    status: () => last,
  };
}
