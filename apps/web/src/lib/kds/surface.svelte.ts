import { createAlertSounds, type AlertSounds, type SoundState } from '@ocopus/client-core';

/**
 * Work-surface theme (decision 2026-10-07): the KDS and the hall board are
 * dark by default whatever the app theme, with a device toggle to light.
 * While the surface is mounted it owns `<html class="dark">`; on the way out
 * the app's own theme comes back.
 */
export function useSurfaceTheme(theme: () => 'dark' | 'light'): void {
  $effect(() => {
    const root = document.documentElement;
    const before = root.classList.contains('dark');
    root.classList.toggle('dark', theme() === 'dark');
    return () => root.classList.toggle('dark', before);
  });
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
