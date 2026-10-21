/**
 * The only script every page loads up front (< 1 KB gz): analytics (the
 * PostHog beacon, ./beacon), UTM carry-through on the CTA, and the click
 * events (brief §6).
 * Pages that show plans add ./pricing-entry (PricingScript.astro).
 */

import { beacon, readChoice } from './beacon';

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

const { phKey, phUrl, phV } = html.dataset;
/** Query keys the funnel may carry; nothing else ever leaves the page. */
const KEYS = ['utm_source', 'utm_medium', 'utm_campaign'];
const SAFE = /^[a-z0-9_-]{1,64}$/;
const here = new URL(location.href);
const carry: [string, string][] = [];
for (const k of KEYS) {
  const v = here.searchParams.get(k)?.toLowerCase();
  if (v && SAFE.test(v)) carry.push([k, v]);
}
const choice = readChoice();
const track = beacon(
  phKey,
  phUrl,
  // The id the visitor allowed under this notice version, else cookieless.
  choice?.granted && choice.v === phV && choice.id,
  {
    // The path only; the carried UTM keys go as properties (PostHog reads them there).
    ...Object.fromEntries(carry),
    $current_url: here.origin + here.pathname,
    $host: here.host,
    $pathname: here.pathname,
    // Where the visit came from: the referring site's host only (none: omitted).
    $referring_domain: document.referrer && new URL(document.referrer).host,
    $raw_user_agent: navigator.userAgent,
    $process_person_profile: false,
  },
);

track('$pageview');
// `mkt:track` (the pricing script's `pricing_view` / `pricing_stale`) stays a
// page event: only the old analytics got those; they aren't in the
// product-event catalog.

// The analytics question (AnalyticsPrompt.astro): its script
// (public/choice.js, < 0.5 KB gz, a plain file so this entry carries no
// import helper) is added only while this device hasn't answered for this
// notice version, on the first scroll. It shows the fixed strip, keeps the
// answer in `luna:analytics` (`{ v, granted, id }`, a random id only after
// Allow) and hides it; test/beacon.test.ts runs it. The footer's
// "Analytics choice" (`/privacy#choice`) asks again, to change it.
if (phKey && (choice?.v !== phV || location.hash == '#choice')) {
  onscroll = () => {
    onscroll = null;
    document.head.appendChild(document.createElement('script')).src = '/choice.js';
  };
}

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
