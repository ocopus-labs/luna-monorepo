/**
 * The only script every page loads up front (< 1 KB gz): cookieless
 * analytics, UTM carry-through on the CTA, and the click events (brief §6).
 * Pages that show plans add ./pricing-entry (PricingScript.astro).
 */

const html = document.documentElement;

// The page's one motion: below-the-fold sections fade in once (brief §3.0).
const reveal = new IntersectionObserver(
  (entries, obs) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      en.target.classList.add('is-in');
      obs.unobserve(en.target);
    }
  },
  { rootMargin: '0px 0px -8% 0px' },
);
for (const el of document.querySelectorAll('.reveal')) reveal.observe(el);
html.classList.add('site-ready');

const domain = html.dataset.analytics;
const host = html.dataset.analyticsHost || 'https://plausible.io';
/** Query keys the funnel may carry; nothing else ever leaves the page. */
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign'];
const SAFE = /^[a-z0-9_-]{1,64}$/;
const here = new URL(location.href);
const carry: [string, string][] = [];
for (const k of KEYS) {
  const v = here.searchParams.get(k)?.toLowerCase();
  if (v && SAFE.test(v)) carry.push([k, v]);
}

type Track = (name: string, props?: Record<string, string>) => void;

const track: Track = (n, p) => {
  if (!domain) return;
  const u = new URL(here.origin + here.pathname);
  for (const [k, v] of carry) u.searchParams.set(k, v);
  fetch(`${host}/api/event`, {
    method: 'POST',
    keepalive: true,
    credentials: 'omit',
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ n, u: u.href, d: domain, r: document.referrer ? new URL(document.referrer).origin : null, p }),
  }).catch(() => {});
};

track('pageview');
document.addEventListener('mkt:track', (e) => {
  const d = (e as CustomEvent).detail;
  if (d?.name) track(d.name, d.props);
});

// MKT-WEB-3: the register page keeps `src` and these keys.
if (carry.length) {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-cta]')) {
    const u = new URL(a.href);
    for (const [k, v] of carry) u.searchParams.set(k, v);
    a.href = u.href;
  }
}

document.addEventListener('click', (e) => {
  const d = (e.target as Element).closest<HTMLElement>('[data-cta],[data-signin],[data-mailto]')?.dataset;
  if (!d) return;
  if (d.cta) track('cta_click', { placement: d.cta, plan: d.plan || 'pro' });
  else if (d.signin) track('signin_click', { placement: d.signin });
  else track('mailto_click', { kind: d.mailto! });
});
document.addEventListener(
  'toggle',
  (e) => {
    const t = e.target as HTMLDetailsElement;
    if (t.open && t.dataset.faq) track('faq_open', { id: t.dataset.faq });
  },
  true,
);




export {};
