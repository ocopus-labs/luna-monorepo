import {
  createAlertSounds,
  type AlertSounds,
  type KdsTheme,
  type KdsThemePref,
  type SoundState,
} from '@ocopus/client-core';
import { themeMode } from '$lib/shell/theme';

/**
 * Work-surface theme: the KDS and the hall board follow the app's own
 * light/dark mode unless this device picked a screen theme. While a picked
 * theme is applied the surface owns `<html class="dark">`; on the way out the
 * app's theme is re-derived from its stored mode (never from a captured
 * class), so a remount or a fast navigation can't leave the app dark.
 */
function appIsDark(): boolean {
  const mode = themeMode();
  return (
    mode === 'dark' ||
    (mode === 'system' && (window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false))
  );
}

export function useSurfaceTheme(pref: () => KdsThemePref): { readonly effective: KdsTheme } {
  let appDark = $state(typeof window !== 'undefined' && appIsDark());
  $effect(() => {
    const p = pref();
    const root = document.documentElement;
    appDark = appIsDark();
    if (p !== 'app') root.classList.toggle('dark', p === 'dark');
    return () => root.classList.toggle('dark', appIsDark());
  });
  return {
    get effective(): KdsTheme {
      const p = pref();
      return p === 'app' ? (appDark ? 'dark' : 'light') : p;
    },
  };
}

/**
 * Alert sounds bound to a mute preference, with a reactive unlock state for
 * the "Sound is blocked — tap to enable" control. Any tap on the page
 * unlocks (ORD-FR-58).
 */
export function useAlertSounds(isMuted: () => boolean): {
  readonly engine: AlertSounds;
  readonly state: SoundState;
  unlock: () => Promise<void>;
} {
  const engine = createAlertSounds({ isMuted });
  let state = $state<SoundState>(engine.state);
  $effect(() => {
    const off = engine.onChange((s) => (state = s));
    const onGesture = () => {
      if (engine.state === 'blocked') void engine.unlock();
    };
    window.addEventListener('pointerdown', onGesture, { capture: true });
    window.addEventListener('keydown', onGesture, { capture: true });
    return () => {
      off();
      window.removeEventListener('pointerdown', onGesture, { capture: true });
      window.removeEventListener('keydown', onGesture, { capture: true });
    };
  });
  return {
    engine,
    get state() {
      return state;
    },
    async unlock() {
      await engine.unlock();
      engine.play('tick');
    },
  };
}
