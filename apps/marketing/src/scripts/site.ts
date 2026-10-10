/**
 * The only script every page ships (≈1 KB gz): cookieless analytics events,
 * UTM carry-through on the CTA, story-beat views, the play-once trigger for
 * M6, and the queue that hydrates the demos one at a time (brief §3.5, §6).
 * Demos and pricing revalidation load on demand, never up front.
 */

const html = document.documentElement;
const lite = html.hasAttribute('data-lite');
const domain = html.dataset.analytics;
const host = html.dataset.analyticsHost || 'https://plausible.io';

/** Query keys the funnel may carry; nothing else ever leaves the page. */
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign'];
const SAFE = /^[a-z0-9_-]{1,64}$/;

function cleanUrl(): string {
  const u = new URL(location.href);
  const q = new URLSearchParams();
  for (const k of KEYS) {
    const v = u.searchParams.get(k)?.toLowerCase();
    if (v && SAFE.test(v)) q.set(k, v);
  }
  const s = q.toString();
  return `${u.origin}${u.pathname}${s ? `?${s}` : ''}`;
}

export function track(name: string, props?: Record<string, string>): void {
  if (!domain) return;
  const body = JSON.stringify({
    n: name,
    u: cleanUrl(),
    d: domain,
    r: document.referrer ? new URL(document.referrer).origin : null,
    ...(props ? { p: props } : {}),
  });
  try {
    fetch(`${host}/api/event`, { method: 'POST', body, keepalive: true, credentials: 'omit', headers: { 'content-type': 'text/plain' } });
  } catch {
    /* analytics never breaks the page */
  }
}

track('pageview');
document.addEventListener('mkt:track', (e) => {
  const d = (e as CustomEvent<{ name: string; props?: Record<string, string> }>).detail;
  if (d?.name) track(d.name, d.props);
});

// UTM carry-through (MKT-WEB-3): the register page keeps `src` + these keys.
const incoming = new URL(location.href).searchParams;
const carry: [string, string][] = [];
for (const k of KEYS) {
  const v = incoming.get(k)?.toLowerCase();
  if (v && SAFE.test(v)) carry.push([k, v]);
}
for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-cta]')) {
  if (!carry.length) break;
  const u = new URL(a.href);
  for (const [k, v] of carry) u.searchParams.set(k, v);
  a.href = u.toString();
}

document.addEventListener('click', (e) => {
  const a = (e.target as Element | null)?.closest<HTMLElement>('[data-cta],[data-signin],[data-mailto]');
  if (!a) return;
  if (a.dataset.cta) track('cta_click', { placement: a.dataset.cta, plan: a.dataset.plan || 'pro' });
  else if (a.dataset.signin) track('signin_click', { placement: a.dataset.signin });
  else if (a.dataset.mailto) track('mailto_click', { kind: a.dataset.mailto });
});

for (const d of document.querySelectorAll<HTMLDetailsElement>('details[data-faq]')) {
  d.addEventListener('toggle', () => d.open && track('faq_open', { id: d.dataset.faq || '' }), { once: false });
}

const io = (cb: (el: HTMLElement) => void, opts: IntersectionObserverInit) =>
  new IntersectionObserver((entries, obs) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      obs.unobserve(en.target);
      cb(en.target as HTMLElement);
    }
  }, opts);

const beats = io((el) => track('story_beat', { beat: el.dataset.beat || '' }), { threshold: 0.5 });
for (const el of document.querySelectorAll<HTMLElement>('[data-beat]')) beats.observe(el);

const once = io((el) => el.classList.add('is-played'), { threshold: 0.45 });
for (const el of document.querySelectorAll<HTMLElement>('[data-play-once]')) once.observe(el);

// Demos: hydrate one at a time, on visibility (or on first tap in lite mode).
const queue: HTMLElement[] = [];
let busy = false;
function pump(): void {
  if (busy) return;
  const el = queue.shift();
  if (!el) return;
  busy = true;
  const idle = (window as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 1));
  idle(() => {
    import('../demos/mount')
      .then((m) => m.hydrateDemo(el))
      .catch(() => el.classList.add('is-broken'))
      .finally(() => {
        busy = false;
        pump();
      });
  });
}
const enqueue = (el: HTMLElement) => {
  if (!queue.includes(el)) queue.push(el);
  pump();
};
const demos = document.querySelectorAll<HTMLElement>('[data-demo]');
if (lite) {
  for (const el of demos) {
    el.querySelector('.demo-try')?.addEventListener('click', () => enqueue(el), { once: true });
  }
} else {
  const near = io(enqueue, { rootMargin: '200px 0px' });
  for (const el of demos) near.observe(el);
}

// Live prices (pricing page and the home price band).
const pricing = document.querySelector<HTMLElement>('[data-pricing]');
if (pricing) {
  const go = () => import('./pricing-live').then((m) => m.revalidate(pricing, track));
  if (pricing.dataset.pricing === 'page') go();
  else io(go, { rootMargin: '300px 0px' }).observe(pricing);
}
