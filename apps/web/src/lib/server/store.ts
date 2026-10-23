import {
  ApiError,
  createCustomerClient,
  isMaintenanceError,
  maintenanceUrl,
  returnToFromUrl,
  type PolicyClient,
} from '@ocopus/client-core';
import { isBusinessPalette, type BusinessPalette } from '@ocopus/domain/browser';
import type { PublicStorefrontTheme } from '@ocopus/client-core';
import { effectiveGuestTheme, type GuestTheme } from '$lib/store/guest-theme';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { serverConfig } from './env';

/**
 * Server side of the storefront and QR routes (PRD 06). These are public:
 * the loads never read a staff or customer session (PRD 00 §5.1); they fetch
 * the business's public config and menu so the first paint is the real menu
 * (PRD 06 §8 performance: menu and config SSR'd).
 */
export function serverStoreClient(
  event: Pick<RequestEvent, 'fetch' | 'getClientAddress'>,
): PolicyClient {
  const { apiOrigin } = serverConfig();
  let clientAddress: string | undefined;
  try {
    clientAddress = event.getClientAddress();
  } catch {
    clientAddress = undefined;
  }
  return createCustomerClient({
    baseUrl: apiOrigin,
    fetch: (req) => event.fetch(req),
    ...(clientAddress && { headers: { 'x-forwarded-for': clientAddress } }),
  });
}

/** Why a store page can't show its menu (ONL-FR-01, -41). */
export type StoreUnavailable = 'not-found' | 'disabled' | 'suspended' | 'unreachable';

export function classifyStoreError(err: unknown): StoreUnavailable {
  if (err instanceof ApiError) {
    if (err.status === 404) return 'not-found';
    if (
      err.code === 'ONLINE_ORDERING_DISABLED' ||
      // Pricing v3: the plan doesn't include online ordering (view-only page).
      err.code === 'ONLINE_ORDERING_UNAVAILABLE' ||
      err.code === 'SELF_ORDER_DISABLED'
    )
      return 'disabled';
    if (err.code === 'BUSINESS_SUSPENDED' || err.status === 403) return 'suspended';
    if (err.status === 400) return 'disabled';
  }
  return 'unreachable';
}

/** Paint the first response in the business's palette (no flash). */
export function adoptPalette(locals: App.Locals, palette: string): BusinessPalette | undefined {
  if (isBusinessPalette(palette)) {
    locals.palette = palette;
    return palette;
  }
  return undefined;
}

/**
 * Paint the first response in the guest page theme (GC2, plan §7.1): the
 * storefront base palette (else the business's), and the owner's accent,
 * forced mode and heading font on <html>. Returns what the page data carries
 * so client navigations keep <html> in step (root layout).
 */
export function adoptStorefrontTheme(
  locals: App.Locals,
  theme: PublicStorefrontTheme,
): { palette: BusinessPalette | undefined; guestTheme: GuestTheme | null } {
  const palette = adoptPalette(locals, theme.basePalette);
  const guestTheme = effectiveGuestTheme(theme);
  if (guestTheme) locals.guestTheme = guestTheme;
  return { palette, guestTheme };
}

/**
 * A customer page's SSR load during platform maintenance (§6.2, G11): a 503
 * `MAINTENANCE` sends the guest to `/maintenance` with this path + query as
 * the way back, instead of rendering "We can't load your order". Anything
 * else returns so the caller classifies it.
 */
export function redirectOnMaintenance(err: unknown, event: Pick<RequestEvent, 'url'>): void {
  if (isMaintenanceError(err)) redirect(303, maintenanceUrl(returnToFromUrl(event.url)));
}
