import '@testing-library/jest-dom/vitest';

// jsdom lacks these; Bits UI floating content and media queries touch them.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
if (!('ResizeObserver' in window)) {
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (!document.elementFromPoint) document.elementFromPoint = () => null;
// Bits UI Select releases implicit pointer capture on pointerdown.
if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
// jsdom has no canvas (it logs "not implemented"): charts then render only
// their sized box, as on the server (charts/engine/EChart.svelte).
HTMLCanvasElement.prototype.getContext = (() => null) as never;

// Bits UI locks body scrolling and pointer events while a modal overlay is
// open and releases the lock asynchronously; reset it so one test's dialog
// can't leave the next test's page inert.
import { afterEach } from 'vitest';
afterEach(() => {
  document.body.style.removeProperty('pointer-events');
  document.body.style.removeProperty('overflow');
});
