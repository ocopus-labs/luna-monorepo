import { resolveBrand, salesEmailOf, type Brand } from '@ocopus/brand';
import { z } from 'zod';

/**
 * Build-time configuration (marketing-brief §4.3, §4.6). Read once from the
 * process env at build, validated with zod; an invalid value fails the build.
 * Nothing here reaches the browser except what a page renders into data-*
 * attributes (the API base for pricing revalidation, the analytics domain).
 */

const flag = z
  .string()
  .optional()
  .transform((v) => v === '1' || v === 'true');

const optionalUrl = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined))
  .pipe(z.url().optional());

const Schema = z.object({
  /** Origin the build fetches `GET /api/v1/subscription/plans` from. */
  API_ORIGIN: optionalUrl,
  /** Origin the browser revalidates prices against; defaults to API_ORIGIN. */
  PUBLIC_API_BASE: optionalUrl,
  /** Trial length shown when the API doesn't send `trial` (MKT-BE-2 fallback). */
  PUBLIC_TRIAL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  /** Plausible site domain; analytics are off when unset. */
  PUBLIC_ANALYTICS_DOMAIN: z.string().trim().min(1).optional(),
  PUBLIC_ANALYTICS_HOST: optionalUrl,
  /** Staging and previews: noindex everywhere. */
  PUBLIC_NOINDEX: flag,
  /** Let a production build ship without prices (it otherwise fails). */
  ALLOW_PRICELESS_BUILD: flag,
  /**
   * Legal pages (compliance PR-5): the Grievance Officer's address and the
   * security contact. Unset: the support address (grievance) and the API's
   * SECURITY_CONTACT_EMAIL, then support (security).
   */
  PUBLIC_GRIEVANCE_EMAIL: z.union([z.literal(''), z.email()]).optional(),
  PUBLIC_SECURITY_EMAIL: z.union([z.literal(''), z.email()]).optional(),
  SECURITY_CONTACT_EMAIL: z.union([z.literal(''), z.email()]).optional(),
});

export interface SiteConfig {
  readonly brand: Brand;
  readonly salesEmail: string;
  readonly apiOrigin: string | null;
  readonly apiBase: string | null;
  readonly trialDaysFallback: number;
  readonly analytics: { readonly domain: string; readonly host: string } | null;
  readonly noindex: boolean;
  readonly allowPricelessBuild: boolean;
  /** Where privacy requests and grievances go (legal pages). */
  readonly grievanceEmail: string;
  /** Where security reports go (`/security`). */
  readonly securityEmail: string;
}

const origin = (u: string | undefined): string | null => (u ? new URL(u).origin : null);

export function readConfig(env: Record<string, string | undefined> = process.env): SiteConfig {
  const parsed = Schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid marketing build env:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const brand = resolveBrand(env);
  const apiOrigin = origin(e.API_ORIGIN);
  return {
    brand,
    salesEmail: salesEmailOf(brand),
    apiOrigin,
    apiBase: origin(e.PUBLIC_API_BASE) ?? apiOrigin,
    trialDaysFallback: e.PUBLIC_TRIAL_DAYS,
    analytics: e.PUBLIC_ANALYTICS_DOMAIN
      ? { domain: e.PUBLIC_ANALYTICS_DOMAIN, host: origin(e.PUBLIC_ANALYTICS_HOST) ?? 'https://plausible.io' }
      : null,
    noindex: e.PUBLIC_NOINDEX,
    allowPricelessBuild: e.ALLOW_PRICELESS_BUILD,
    grievanceEmail: e.PUBLIC_GRIEVANCE_EMAIL || brand.supportEmail,
    securityEmail: e.PUBLIC_SECURITY_EMAIL || e.SECURITY_CONTACT_EMAIL || brand.supportEmail,
  };
}

/** The build's config, read once. */
export const CONFIG: SiteConfig = readConfig();
export const BRAND = CONFIG.brand;
