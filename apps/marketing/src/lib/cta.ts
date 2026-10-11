import { BRAND } from './config';

/**
 * The one CTA (marketing-brief §1.1): "Start free trial" →
 * `{appUrl}/register?plan=<slug>&src=<placement>`. `src` is a low-cardinality
 * placement enum; the register page keeps it with any utm_* keys (MKT-WEB-3).
 */
export const PLACEMENTS = [
  'header',
  'hero',
  'beat_pos',
  'beat_kds',
  'beat_tables',
  'beat_qr',
  'beat_close',
  'price_band',
  'pricing_free',
  'pricing_pro',
  'pricing_final',
  'final',
  '404',
  'contact',
  'feature',
  'use_case',
  'guide',
  'compare',
  'faq',
  'glossary',
] as const;
export type Placement = (typeof PLACEMENTS)[number];

export const CTA_LABEL = 'Start free trial';

export function ctaHref(placement: Placement, plan = 'pro', appUrl = BRAND.appUrl): string {
  const u = new URL('/register', appUrl);
  u.searchParams.set('plan', plan);
  u.searchParams.set('src', placement);
  return u.toString();
}

export const signInHref = (appUrl = BRAND.appUrl): string => new URL('/login', appUrl).toString();

/** `mailto:` with a prefilled subject. */
export const mailto = (email: string, subject: string): string =>
  `mailto:${email}?subject=${encodeURIComponent(subject)}`;
