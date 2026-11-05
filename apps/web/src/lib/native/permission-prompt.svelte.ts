import { detectRuntime } from '@ocopus/client-core';
import { IS_SPA } from '$lib/platform';
import {
  ensurePermission,
  type GateResult,
  type PermissionName,
  type RationaleMode,
  type RationaleUi,
} from './permissions';

/**
 * The one explanation screen before Android's permission dialog
 * (`PermissionPrompt.svelte`, mounted by the root layout in the Android app).
 * `explain()` opens it and resolves with the person's answer.
 */
class PermissionPromptState {
  current = $state<{ name: PermissionName; mode: RationaleMode } | null>(null);
  #resolve: ((ok: boolean) => void) | null = null;

  explain = (name: PermissionName, mode: RationaleMode): Promise<boolean> => {
    this.#resolve?.(false);
    this.current = { name, mode };
    return new Promise((resolve) => (this.#resolve = resolve));
  };

  answer(ok: boolean): void {
    const resolve = this.#resolve;
    this.#resolve = null;
    this.current = null;
    resolve?.(ok);
  }
}

export const permissionPrompt = new PermissionPromptState();

const ui: RationaleUi = { explain: permissionPrompt.explain };

/** In the Android app (the only shell with a `LunaShell` plugin). */
export function inAndroidApp(): boolean {
  return IS_SPA && detectRuntime() === 'capacitor-android';
}

/**
 * Ask for `name` just in time. Outside the Android app it resolves
 * `granted` at once: the browser and the Windows app ask on their own.
 */
export async function nativePermission(name: PermissionName): Promise<GateResult> {
  if (!inAndroidApp()) return 'granted';
  try {
    const shell = await import('./luna-shell');
    return await ensurePermission(name, shell.permissionBridge(), ui);
  } catch {
    // An older APK without the plugin: let the WebView ask as before.
    return 'granted';
  }
}

/** A short haptic tick in the Android app (scan success); nothing elsewhere. */
export function nativeHaptic(kind: 'success' | 'error'): void {
  if (!inAndroidApp()) return;
  void import('./luna-shell').then((s) => s.haptic(kind)).catch(() => undefined);
}
