import type { KioskSettingsScreen, KioskStatus } from '@ocopus/capacitor-device';
import { untrack } from 'svelte';
import { kioskPlan, shouldStartLock, type KioskDevice, type KioskPlan } from './kiosk';
import { deviceProfile, readShared } from './profile.svelte';

/**
 * The kiosk on this device (NAT-06): keep the screen on, pin or lock the app,
 * start on boot. Only the Android app has one: `startKiosk` is called from
 * the Capacitor shell with the plugin's methods, so this module never imports
 * Capacitor and a plain browser leaves `kioskState.available` false.
 *
 * Leaving the lock is never done here on its own: `release()` is called only
 * after the API approved a manager's PIN (`KioskExitDialog`). Changing what
 * the device opens as doesn't unlock it either; only unpairing does (a
 * manager removed the device, so it no longer belongs to the business).
 */

/** What the Capacitor shell hands over (a plain object over the plugin). */
export interface KioskBridge {
  status(): Promise<KioskStatus>;
  setKeepAwake(enabled: boolean): Promise<void>;
  startLockTask(): Promise<KioskStatus>;
  stopLockTask(): Promise<KioskStatus>;
  setLock(deviceId: string, enabled: boolean): Promise<KioskStatus>;
  setBootStart(enabled: boolean): Promise<KioskStatus>;
  openSettings(screen: KioskSettingsScreen): Promise<void>;
}

class KioskState {
  status = $state<KioskStatus | null>(null);
  #bridge: KioskBridge | null = null;
  /** Android asks "pin this app?" each time; ask by ourselves once per launch. */
  #asked = false;

  /** The Android app, with the plugin answering. */
  get available(): boolean {
    return this.status !== null;
  }

  /** This install as a paired shared device, or null. */
  get device(): KioskDevice | null {
    const shared = deviceProfile.shared ?? readShared();
    return shared ? { deviceId: shared.deviceId, mode: shared.mode } : null;
  }

  get plan(): KioskPlan {
    return kioskPlan(this.device, this.status?.lockPreference ?? null);
  }

  /** Pinned or locked right now. */
  get active(): boolean {
    return !!this.status && this.status.lockTaskMode !== 'none';
  }

  /** The back button must not leave the app. */
  get holdsApp(): boolean {
    return this.active || this.plan.lock;
  }

  attach(bridge: KioskBridge): void {
    this.#bridge = bridge;
  }

  /** Re-read the native state; with `reapply`, put the plan back (resume, launch). */
  async refresh(reapply = false): Promise<void> {
    const bridge = this.#bridge;
    if (!bridge) return;
    this.status = await bridge.status();
    if (reapply) await this.apply();
  }

  /** Bring the device in line with its plan. */
  async apply(): Promise<void> {
    const bridge = this.#bridge;
    const status = this.status;
    if (!bridge || !status) return;
    const device = this.device;
    if (!device) {
      // Unpaired (removed by a manager): it isn't the business's terminal any more.
      if (status.keepAwake) await bridge.setKeepAwake(false);
      this.status = status.lockTaskMode !== 'none' ? await bridge.stopLockTask() : status;
      if (this.status.keepAwake) this.status = { ...this.status, keepAwake: false };
      return;
    }
    const plan = this.plan;
    if (plan.keepAwake !== status.keepAwake) {
      await bridge.setKeepAwake(plan.keepAwake);
      this.status = { ...status, keepAwake: plan.keepAwake };
    }
    if (
      shouldStartLock({
        plan,
        mode: status.lockTaskMode,
        deviceOwner: status.deviceOwner,
        askedThisLaunch: this.#asked,
      })
    ) {
      this.#asked = true;
      this.status = await bridge.startLockTask();
      this.#awaitConfirm();
    }
  }

  #confirmTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * On an ordinary device the pin only starts once the person confirms
   * Android's prompt, which the app isn't told about: look again every
   * second for a while.
   */
  #awaitConfirm(): void {
    if (!this.status || this.status.lockTaskMode !== 'none' || this.#confirmTimer) return;
    let tries = 0;
    this.#confirmTimer = setInterval(() => {
      tries += 1;
      void this.refresh().finally(() => {
        if ((this.status && this.status.lockTaskMode !== 'none') || tries >= 30) {
          if (this.#confirmTimer) clearInterval(this.#confirmTimer);
          this.#confirmTimer = null;
        }
      });
    }, 1000);
  }

  /** Turn the lock on for this device and pin / lock now. No PIN needed to lock. */
  async enable(): Promise<void> {
    const bridge = this.#bridge;
    const device = this.device;
    if (!bridge || !device) return;
    this.status = await bridge.setLock(device.deviceId, true);
    this.#asked = true;
    this.status = await bridge.startLockTask();
    this.#awaitConfirm();
  }

  /** Only after the API approved a manager's PIN: turn the lock off and leave it. */
  async release(): Promise<void> {
    const bridge = this.#bridge;
    const device = this.device;
    if (!bridge) return;
    if (device) this.status = await bridge.setLock(device.deviceId, false);
    this.status = await bridge.stopLockTask();
  }

  async setBootStart(enabled: boolean): Promise<void> {
    const bridge = this.#bridge;
    if (!bridge) return;
    this.status = await bridge.setBootStart(enabled);
  }

  async openSettings(screen: KioskSettingsScreen): Promise<void> {
    await this.#bridge?.openSettings(screen);
  }
}

/** The app's one kiosk (a module singleton: one device per page). */
export const kioskState = new KioskState();

let started = false;

/** From the Capacitor shell, once per page load. */
export function startKiosk(bridge: KioskBridge): void {
  if (started) return;
  started = true;
  kioskState.attach(bridge);
  void kioskState.refresh(true).catch(() => undefined);
  $effect.root(() => {
    $effect(() => {
      // Re-apply when the paired device or its mode changes (pairing, the
      // heartbeat, Settings › Devices).
      void deviceProfile.shared?.deviceId;
      void deviceProfile.shared?.mode;
      untrack(() => void kioskState.apply().catch(() => undefined));
    });
  });
}
