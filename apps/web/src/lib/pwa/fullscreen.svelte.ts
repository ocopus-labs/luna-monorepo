/**
 * Whether the Full screen control makes sense here (pwa-brief §4.6): iPhone
 * Safari doesn't support `requestFullscreen` on the document and iPad only
 * partly, so the control is hidden where `document.fullscreenEnabled` is
 * false. An installed standalone app has no browser chrome anyway. False
 * during SSR and until mounted, so the first paint never shows a dead control.
 */
export function useFullscreenAvailable(): { readonly current: boolean } {
  // Not a derived: it must stay false through SSR and hydration, then read
  // the browser once mounted.
  // eslint-disable-next-line svelte/prefer-writable-derived
  let current = $state(false);
  $effect(() => {
    current = document.fullscreenEnabled === true;
  });
  return {
    get current() {
      return current;
    },
  };
}
