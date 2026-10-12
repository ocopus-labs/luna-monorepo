/**
 * Shared design tokens + per-tenant branding context.
 *
 * Consumed by email templates, PDF service, and Excel service so all
 * customer-facing artefacts stay visually consistent.
 *
 * Per-tenant brand color/logo lives in Restaurant.settings.branding
 * (no schema migration needed — settings is JSON):
 *   settings.branding = { color?: '#RRGGBB', logoUrl?: string, accent?: string }
 * Falls back to platform defaults when absent.
 */

import { primaryFrontendUrl } from '../common/utils';

/**
 * The product and the company that makes it. Mirrors `BRAND.name` and
 * `BRAND.company` in `packages/brand` (the API is CommonJS and doesn't import
 * that source-only ESM package): change both together.
 */
export const PRODUCT_NAME = 'Luna';
export const COMPANY_NAME = 'Ocopus Labs';

/**
 * Fallbacks for when SUPPORT_EMAIL / FRONTEND_URL are unset.
 * TODO(domain): the domain isn't chosen yet, so these are the same
 * placeholders `packages/brand` uses. Set the env vars in every deploy.
 */
export const PLACEHOLDER_SUPPORT_EMAIL = 'support@example.in';
export const PLACEHOLDER_APP_URL = 'https://app.example.in';

export const tokens = {
  ink: {
    900: '#0B0B0F',
    700: '#1F2937',
    500: '#4B5563',
    300: '#9CA3AF',
  },
  surface: {
    page: '#FAFAF9',
    card: '#FFFFFF',
    subtle: '#F4F4F5',
    line: '#E5E7EB',
    band: '#F8FAFC',
  },
  accent: {
    default: '#111827',
    success: '#0F766E',
    warn: '#B45309',
    danger: '#B91C1C',
    info: '#1E40AF',
  },
  radius: { sm: 4, md: 8, lg: 12 },
  font: {
    sans: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Consolas, monospace',
  },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 40 },
} as const;

export interface BrandContext {
  /** Display name shown in headers/footers. Defaults to the product name. */
  appName: string;
  /** The company behind the product, for © lines. */
  companyName: string;
  /** Optional logo URL (Cloudinary). When set, replaces wordmark. */
  logoUrl?: string;
  /** Accent color used for buttons, totals rule, badges. */
  accent: string;
  /** Support contact shown in footer. */
  supportEmail: string;
  /** Public web URL (dashboard / marketing). */
  appUrl: string;
  /** Optional formatted address string for invoice/PDF headers. */
  address?: string;
  /** Optional tax ID string ("GSTIN: …") for footers. */
  taxId?: string;
}

const PLATFORM_DEFAULTS: BrandContext = {
  appName: PRODUCT_NAME,
  companyName: COMPANY_NAME,
  accent: tokens.accent.default,
  supportEmail: process.env.SUPPORT_EMAIL || PLACEHOLDER_SUPPORT_EMAIL,
  // Keeps this file's own production fallback rather than the localhost one
  // primaryFrontendUrl() applies when FRONTEND_URL is unset.
  appUrl: process.env.FRONTEND_URL
    ? primaryFrontendUrl()
    : PLACEHOLDER_APP_URL,
};

export function platformBrand(): BrandContext {
  return { ...PLATFORM_DEFAULTS };
}

/**
 * Build a BrandContext from a Restaurant row (already loaded).
 * Pass `null` / `undefined` to get platform defaults.
 */
export function brandFromBusiness(
  business?: {
    name?: string | null;
    logo?: string | null;
    settings?: any;
    address?: any;
    businessInfo?: any;
  } | null,
): BrandContext {
  const base = platformBrand();
  if (!business) return base;

  const branding =
    (business.settings && typeof business.settings === 'object'
      ? (business.settings.branding ?? {})
      : {}) || {};

  const accent =
    typeof branding.color === 'string'
      ? branding.color
      : typeof branding.accent === 'string'
        ? branding.accent
        : base.accent;

  const address = formatAddress(business.address);
  const taxId =
    business.businessInfo && typeof business.businessInfo === 'object'
      ? business.businessInfo.gstin || business.businessInfo.taxId
      : undefined;

  return {
    ...base,
    appName: business.name?.trim() || base.appName,
    logoUrl:
      branding.logoUrl ||
      (business.logo && /^https?:/.test(business.logo)
        ? business.logo
        : undefined),
    accent: isHexColor(accent) ? accent : base.accent,
    address,
    taxId,
  };
}

function formatAddress(address: any): string | undefined {
  if (!address || typeof address !== 'object') return undefined;
  const parts = [
    address.line1,
    address.line2,
    address.city,
    address.state,
    address.postalCode || address.pincode,
  ].filter((p) => typeof p === 'string' && p.trim().length > 0);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

/**
 * Convenience: derive a slightly darker shade of the accent for hover/total
 * rules. Returns the original color if parsing fails.
 */
export function darken(hex: string, amount = 0.12): string {
  if (!isHexColor(hex)) return hex;
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, ((n >> 16) & 0xff) - Math.round(255 * amount));
  const g = Math.max(0, ((n >> 8) & 0xff) - Math.round(255 * amount));
  const b = Math.max(0, (n & 0xff) - Math.round(255 * amount));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}
