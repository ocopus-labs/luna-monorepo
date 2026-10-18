import { m } from '@ocopus/i18n/messages';
import {
  detectRuntime,
  STORAGE_KEYS,
  browserStorage,
  readStored,
  writeStored,
} from '@ocopus/client-core';
import type { OwnerRelockMinutes } from '@ocopus/domain/browser';
import { IS_SPA } from '$lib/platform';
import type { OwnerLockBridge } from '$lib/native/capacitor';
import { deviceProfile } from './profile.svelte';
import { relockApplies, relockMinutesFrom, shouldRelock, unlockProblem } from './owner-lock';

interface Stored {
  minutes?: unknown;
  pausedAt?: unknown;
}

function inAndroidApp(): boolean {
  return IS_SPA && detectRuntime() === 'capacitor-android';
}

/** The native bridge, loaded only inside the app (its own lazy chunk). */
async function bridge(): Promise<OwnerLockBridge | null> {
  if (!inAndroidApp()) return null;
  return import('$lib/native/capacitor').then((mod) => mod.ownerLockBridge()).catch(() => null);
}

function readPref(): Stored {
  return readStored<Stored>(browserStorage(), STORAGE_KEYS.ownerLock) ?? {};
}

function writePref(patch: Stored): void {
  writeStored(browserStorage(), STORAGE_KEYS.ownerLock, { ...readPref(), ...patch });
}

/**
 * Owner home's biometric re-lock (NAT-08). While Owner home is open on a
 * personal phone in the app, going to the background stamps the time; coming
 * back after the chosen minutes (default 5) covers the figures until the
 * system prompt (fingerprint, face or the screen lock) succeeds. A relaunch
 * after the app was killed checks the same stamp. Shared devices and the web
 * app never lock (`relockApplies`).
 */
class OwnerLockState {
  locked = $state(false);
  unlocking = $state(false);
  problem = $state<string | null>(null);
  minutes = $state<OwnerRelockMinutes>(relockMinutesFrom(undefined));
  /** The phone has no biometric or screen lock set up, so nothing can lock. */
  noLock = $state(false);
  /** Whether this device can lock at all (personal phone in the app). */
  applies = $state(false);
  #bridge: OwnerLockBridge | null = null;

  /** Start on Owner home's mount; returns the cleanup for its unmount. */
  start(): () => void {
    const stored = readPref();
    this.minutes = relockMinutesFrom(stored.minutes);
    this.applies = relockApplies({ inApp: inAndroidApp(), shared: !!deviceProfile.shared });
    if (!this.applies) return () => {};
    const pausedAt = typeof stored.pausedAt === 'number' ? stored.pausedAt : null;
    if (shouldRelock(pausedAt, Date.now(), this.minutes)) this.locked = true;

    let stopped = false;
    const offs: Array<() => void> = [];
    void bridge().then(async (b) => {
      if (!b || stopped) return;
      this.#bridge = b;
      offs.push(await b.onPause(() => writePref({ pausedAt: Date.now() })));
      offs.push(
        await b.onResume(() => {
          const at = readPref().pausedAt;
          if (shouldRelock(typeof at === 'number' ? at : null, Date.now(), this.minutes)) {
            this.locked = true;
            this.problem = null;
          }
          writePref({ pausedAt: null });
        }),
      );
      if (this.locked) void this.unlock();
    });
    return () => {
      stopped = true;
      for (const off of offs) off();
    };
  }

  setMinutes(minutes: OwnerRelockMinutes): void {
    this.minutes = minutes;
    writePref({ minutes });
  }

  /** Show the system prompt; unlocks on success. */
  async unlock(): Promise<void> {
    if (this.unlocking) return;
    const b = this.#bridge ?? (await bridge());
    if (!b) {
      this.locked = false;
      return;
    }
    this.unlocking = true;
    this.problem = null;
    // A phone with no fingerprint, face or screen lock has nothing to ask:
    // the lock would only trap the owner. Owner home says how to fix it.
    if (!(await b.available().catch(() => false))) {
      this.locked = false;
      this.unlocking = false;
      this.noLock = true;
      return;
    }
    try {
      await b.authenticate('Unlock Owner home', 'Today’s figures are on this screen');
      this.locked = false;
      writePref({ pausedAt: null });
    } catch (error) {
      this.problem = unlockProblem((error as { code?: string } | null)?.code ?? 'BIOMETRIC_FAILED');
    } finally {
      this.unlocking = false;
    }
  }
}

export const ownerLock = new OwnerLockState();

/**
 * The approval re-auth on the phone (brief §6.3 E8: "biometric before
 * approving"): the system prompt, then the request goes out signed by this
 * phone's Keystore key. Resolves `true` on success, `false` on cancel;
 * `null` outside the app (the sheet asks for the password instead).
 */
export async function confirmOnDevice(subtitle: string): Promise<boolean | null> {
  if (deviceProfile.shared) return null;
  const b = await bridge();
  if (!b) return null;
  if (!(await b.available().catch(() => false))) return null;
  try {
    await b.authenticate(m.device_owner_approve_request(), subtitle);
    return true;
  } catch {
    return false;
  }
}
