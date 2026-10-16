import type {
  OfflineApproverResult,
  OfflineClockStatus,
  OfflinePinBridge,
  OfflinePinStatus,
  OfflineUnlockResult,
} from '@ocopus/client-core';
import { STORAGE_KEYS, browserStorage, readStored } from '@ocopus/client-core';
import {
  OFFLINE_PIN_LOCK_MS,
  OFFLINE_PIN_MAX_ATTEMPTS,
  advanceOfflineClock,
  observeServerTime,
  offlineClockNow,
  offlinePinProblem,
  parseOfflineClock,
  type OfflineClockState,
} from '@ocopus/domain/browser';

/**
 * A TEST DOUBLE of the native PIN bridge, for the Playwright suite only
 * (compiled in when the SPA is built with `VITE_E2E_PIN_BRIDGE=1`; normal
 * builds never import this file). It follows the native rules (6 digits,
 * 5 tries → 15 min, a second lockout → sign in online, no changing someone
 * else's PIN, sign-out removal, the high-water clock) so the web flows
 * can be exercised in Chromium, but it is NOT secure: state sits in
 * localStorage and the "hash" is a plain SHA-256. The real implementations
 * are `apps/desktop/src-tauri/src/session.rs` (Argon2id, Credential Manager)
 * and `packages/capacitor-device/.../OfflineVault.kt` (Argon2id, Keystore).
 */

const KEY = 'ocopus:e2e-pin-bridge';

interface Rec {
  hash: string;
  failures: number;
  lockedUntil: number | null;
  lockouts?: number;
  keep: boolean;
  setAt: number;
}

/** Lockouts in a row before an online sign-in is needed (`MAX_LOCKOUTS` natively). */
const MAX_LOCKOUTS = 2;

interface State {
  sessionUser: string | null;
  pins: Record<string, Rec>;
  clock: OfflineClockState | null;
}

// The app process's memory (lock state, who unlocked) survives a page reload
// natively; here it lives in sessionStorage, so a new tab is a "restart".
const PROCESS_KEY = 'ocopus:e2e-pin-bridge:process';
function proc(): { locked: boolean | null; active: string | null } {
  try {
    const v = JSON.parse(sessionStorage.getItem(PROCESS_KEY) ?? 'null') as {
      locked: boolean | null;
      active: string | null;
    } | null;
    if (v) return v;
  } catch {
    // fall through
  }
  return { locked: null, active: null };
}
let { locked, active } = proc();
const keepProc = () => sessionStorage.setItem(PROCESS_KEY, JSON.stringify({ locked, active }));

function load(): State {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as State | null;
    if (v && typeof v === 'object') {
      return {
        sessionUser: v.sessionUser ?? null,
        pins: v.pins ?? {},
        clock: parseOfflineClock(v.clock),
      };
    }
  } catch {
    // fall through
  }
  return { sessionUser: null, pins: {}, clock: null };
}

const save = (s: State) => {
  localStorage.setItem(KEY, JSON.stringify(s));
  keepProc();
};

async function sha(pin: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`e2e:${pin}`));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

function tick(s: State): OfflineClockStatus {
  const now = Date.now();
  s.clock = advanceOfflineClock(s.clock, now);
  save(s);
  return { ...s.clock, now: offlineClockNow(s.clock, now) };
}

/**
 * The native shells clear the session user (and their PIN unless kept) when
 * the session token is cleared on sign-out. The double has no token of its
 * own, so it watches the SPA's web token: gone = signed out.
 */
function signedOutSince(s: State): void {
  if (!s.sessionUser) return;
  if (readStored<string>(browserStorage(), STORAGE_KEYS.nativeSessionToken)) return;
  const r = s.pins[s.sessionUser];
  if (r && !r.keep) delete s.pins[s.sessionUser];
  s.sessionUser = null;
  active = null;
  locked = false;
  save(s);
}

function status(): OfflinePinStatus {
  const s = load();
  signedOutSince(s);
  const clock = tick(s);
  const steady = Math.max(Date.now(), s.clock?.highWater ?? 0);
  if (locked === null) locked = !!(s.sessionUser && s.pins[s.sessionUser]);
  const users = Object.entries(s.pins).map(([userId, r]) => {
    const until = r.lockedUntil && r.lockedUntil > steady ? r.lockedUntil : null;
    const needsOnline = (r.lockouts ?? 0) >= MAX_LOCKOUTS;
    return {
      userId,
      keep: r.keep,
      remaining: until || needsOnline ? 0 : OFFLINE_PIN_MAX_ATTEMPTS - r.failures,
      lockedUntil: until ? until + (s.clock?.skewMs ?? 0) : null,
      needsOnline,
      setAt: r.setAt,
    };
  });
  return {
    locked,
    activeUser: active,
    sessionUser: s.sessionUser,
    set: !!(s.sessionUser && s.pins[s.sessionUser]),
    users,
    clock,
  };
}

/** The PIN check `unlock` and `verifyApprover` share (counts failures, as natively). */
async function checkPin(userId: string, pin: string): Promise<OfflineUnlockResult> {
  const s = load();
  const r = s.pins[userId];
  if (!r) fail('NO_PIN', 'No PIN for that person here.');
  tick(s);
  const steady = Math.max(Date.now(), s.clock?.highWater ?? 0);
  const skew = s.clock?.skewMs ?? 0;
  if ((r.lockouts ?? 0) >= MAX_LOCKOUTS) {
    return { unlocked: false, remaining: 0, lockedUntil: null, needsOnline: true };
  }
  if (r.lockedUntil && r.lockedUntil > steady) {
    return { unlocked: false, remaining: 0, lockedUntil: r.lockedUntil + skew, needsOnline: false };
  }
  if (r.lockedUntil) {
    r.lockedUntil = null;
    r.failures = 0;
  }
  if (/^\d{6}$/.test(pin) && (await sha(pin)) === r.hash) {
    r.failures = 0;
    r.lockouts = 0;
    save(s);
    return {
      unlocked: true,
      remaining: OFFLINE_PIN_MAX_ATTEMPTS,
      lockedUntil: null,
      needsOnline: false,
    };
  }
  r.failures += 1;
  let result: OfflineUnlockResult;
  if (r.failures >= OFFLINE_PIN_MAX_ATTEMPTS) {
    r.failures = 0;
    r.lockouts = (r.lockouts ?? 0) + 1;
    const needsOnline = r.lockouts >= MAX_LOCKOUTS;
    r.lockedUntil = needsOnline ? null : steady + OFFLINE_PIN_LOCK_MS;
    result = {
      unlocked: false,
      remaining: 0,
      lockedUntil: r.lockedUntil === null ? null : r.lockedUntil + skew,
      needsOnline,
    };
  } else {
    result = {
      unlocked: false,
      remaining: OFFLINE_PIN_MAX_ATTEMPTS - r.failures,
      lockedUntil: null,
      needsOnline: false,
    };
  }
  save(s);
  return result;
}

export function e2ePinBridge(): OfflinePinBridge {
  return {
    status: async () => status(),
    async setSessionUser(userId) {
      const s = load();
      if (s.sessionUser && s.sessionUser !== userId) {
        // A new sign-in in the browser double (no token to compare): the
        // previous person's PIN goes unless kept, like a sign-out.
        if (s.pins[s.sessionUser] && !s.pins[s.sessionUser]!.keep) delete s.pins[s.sessionUser];
        active = null;
      }
      if (active && active !== userId) fail('OTHER_USER', 'Someone else is using the app offline.');
      s.sessionUser = userId;
      // Signed in online with the password: an online-only lock ends.
      const r = s.pins[userId];
      if (r) Object.assign(r, { lockouts: 0, failures: 0, lockedUntil: null });
      save(s);
      return status();
    },
    async setPin(userId, pin, keep) {
      if (locked) fail('LOCKED', 'Enter your PIN to carry on.');
      const s = load();
      if (s.sessionUser !== userId)
        fail('NOT_SIGNED_IN_USER', 'Only the person signed in can set their PIN.');
      if (active && active !== userId)
        fail('NOT_SIGNED_IN_USER', 'Only that person can change it.');
      if (offlinePinProblem(pin))
        fail('INVALID_INPUT', 'A PIN is 6 digits, not a repeat or a run.');
      s.pins[userId] = {
        hash: await sha(pin),
        failures: 0,
        lockedUntil: null,
        lockouts: 0,
        keep,
        setAt: Date.now(),
      };
      save(s);
      active = userId;
      return status();
    },
    async clearPin(userId) {
      if (locked) fail('LOCKED', 'Enter your PIN to carry on.');
      const s = load();
      const own = active ? active === userId : s.sessionUser === userId;
      if (!own) fail('NOT_SIGNED_IN_USER', 'Not yours.');
      delete s.pins[userId];
      save(s);
      return status();
    },
    async unlock(userId, pin): Promise<OfflineUnlockResult> {
      const result = await checkPin(userId, pin);
      if (result.unlocked) {
        active = userId;
        locked = false;
        keepProc();
      }
      return result;
    },
    async verifyApprover(userId, pin): Promise<OfflineApproverResult> {
      // OFF-07: the manager's PIN, without unlocking as them (natively too).
      if (status().locked) fail('LOCKED', 'Unlock the app first.');
      const r = await checkPin(userId, pin);
      return {
        verified: r.unlocked,
        remaining: r.remaining,
        lockedUntil: r.lockedUntil,
        needsOnline: r.needsOnline,
      };
    },
    async lock() {
      const s = load();
      if (Object.keys(s.pins).length > 0 && s.sessionUser) {
        locked = true;
        active = null;
      }
      return status();
    },
    async clock(serverMs) {
      const s = load();
      if (serverMs === undefined) return tick(s);
      const now = Date.now();
      s.clock = observeServerTime(s.clock, serverMs, now);
      save(s);
      return { ...s.clock, now: offlineClockNow(s.clock, now) };
    },
  };
}
