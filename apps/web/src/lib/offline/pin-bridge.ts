import { detectRuntime, type OfflinePinBridge } from '@ocopus/client-core';
import { browser } from '$app/environment';
import { IS_SPA } from '$lib/platform';

/**
 * The device PIN bridge for this shell (OFF-02c): the Windows app's Rust
 * commands or the Android plugin's `OfflineVault`, loaded lazily so neither
 * reaches the web build's entry chunks. A plain browser has none: device
 * PINs, the offline grant and offline writes are app-only (W11).
 *
 * `VITE_E2E_PIN_BRIDGE=1` (an SPA built for the Playwright suite only) swaps
 * in a test double for the plain-browser SPA, so the web code can be driven
 * end to end; normal builds compile that branch away.
 */
let bridge: Promise<OfflinePinBridge | null> | null = null;

export function pinBridgeRuntime(): 'tauri' | 'capacitor-android' | 'e2e' | null {
  if (!IS_SPA || !browser) return null;
  const runtime = detectRuntime();
  if (runtime === 'tauri' || runtime === 'capacitor-android') return runtime;
  if (import.meta.env.VITE_E2E_PIN_BRIDGE === '1') return 'e2e';
  return null;
}

/** Whether this shell keeps device PINs (the Windows and Android apps). */
export function devicePinsAvailable(): boolean {
  return pinBridgeRuntime() !== null;
}

export function loadPinBridge(): Promise<OfflinePinBridge | null> {
  bridge ??= (async () => {
    const runtime = pinBridgeRuntime();
    if (runtime === 'tauri') return (await import('$lib/native/tauri')).pinBridge();
    if (runtime === 'capacitor-android') return (await import('$lib/native/capacitor')).pinBridge();
    if (import.meta.env.VITE_E2E_PIN_BRIDGE === '1' && runtime === 'e2e') {
      return (await import('./e2e-pin-bridge')).e2ePinBridge();
    }
    return null;
  })().catch(() => null);
  return bridge;
}
