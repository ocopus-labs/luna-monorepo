export type Track = (name: string, props?: Record<string, string>) => void;

/**
 * Loaded on first interaction (src/scripts/site.ts): story-beat views, the
 * play-once trigger for M6, live price revalidation, and the queue that
 * hydrates the demos one at a time (brief §3.5): on visibility, or on "Tap to
 * try" in lite mode.
 */

const io = (cb: (el: HTMLElement) => void, opts: IntersectionObserverInit) =>
  new IntersectionObserver((entries, obs) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      obs.unobserve(en.target);
      cb(en.target as HTMLElement);
    }
  }, opts);

let enqueueDemo: (el: HTMLElement) => void = () => {};

/** Hydrate one demo now (lite mode's "Tap to try"). */
export function hydrateNow(el: HTMLElement): void {
  enqueueDemo(el);
}

export function start(track: Track): void {
  const lite = document.documentElement.hasAttribute('data-lite');

  const beats = io((el) => track('story_beat', { beat: el.dataset.beat || '' }), { threshold: 0.5 });
  for (const el of document.querySelectorAll<HTMLElement>('[data-beat]')) beats.observe(el);

  const once = io((el) => el.classList.add('is-played'), { threshold: 0.45 });
  for (const el of document.querySelectorAll<HTMLElement>('[data-play-once]')) once.observe(el);

  const queue: HTMLElement[] = [];
  let busy = false;
  const idle: (cb: () => void) => void = window.requestIdleCallback ?? ((cb) => setTimeout(cb, 1));
  const pump = (): void => {
    const el = busy ? undefined : queue.shift();
    if (!el) return;
    busy = true;
    idle(() => {
      import('../demos/mount')
        .then((m) => m.hydrateDemo(el))
        .catch(() => el.classList.add('is-broken'))
        .finally(() => {
          busy = false;
          pump();
        });
    });
  };
  const enqueue = (el: HTMLElement) => {
    if (!queue.includes(el)) queue.push(el);
    pump();
  };
  enqueueDemo = enqueue;
  const demos = document.querySelectorAll<HTMLElement>('[data-demo]');
  // Lite mode: demos wait for their "Tap to try" (site.ts calls hydrateNow).
  if (!lite) {
    const near = io(enqueue, { rootMargin: '200px 0px' });
    for (const el of demos) near.observe(el);
  }

  const pricing = document.querySelector<HTMLElement>('[data-pricing]');
  if (pricing) {
    const go = () => void import('./pricing-live').then((m) => m.revalidate(pricing, track));
    if (pricing.dataset.pricing === 'page') go();
    else io(go, { rootMargin: '300px 0px' }).observe(pricing);
  }
}
