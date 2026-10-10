/**
 * On pages with the story or live prices: loads ./story on the first scroll,
 * tap or key (or straight away on an anchor, a restored scroll, or /pricing),
 * so none of it counts against the first paint. Events go through site.ts.
 */
import type { Track } from './story';

const track: Track = (name, props) => document.dispatchEvent(new CustomEvent('mkt:track', { detail: { name, props } }));

let loaded: Promise<typeof import('./story')> | null = null;
function load(first?: HTMLElement): void {
  loaded ??= import('./story').then((m) => (m.start(track), m));
  if (first) void loaded.then((m) => m.hydrateNow(first));
}

// Lite mode: a demo hydrates on its "Tap to try".
document.addEventListener('click', (e) => {
  const demo = (e.target as Element).closest('.demo-try')?.closest<HTMLElement>('[data-demo]');
  if (demo) load(demo);
});

const EVENTS = ['scroll', 'pointerdown', 'keydown', 'touchstart'];
if (location.hash || scrollY > 0 || document.querySelector('[data-pricing="page"]')) load();
else for (const ev of EVENTS) addEventListener(ev, () => load(), { passive: true, once: true });
