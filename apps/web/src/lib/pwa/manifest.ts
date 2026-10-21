import { DEFAULT_BUSINESS_PALETTE } from '@ocopus/domain/browser';
import { PALETTE_HEX } from './colors.generated';

/**
 * The one staff web app manifest (pwa-brief §4.2, D-A4, PWA-03). The shape is
 * fixed; only the name comes from `PUBLIC_APP_NAME` at runtime. No manifest
 * is ever linked from guest, public, store, display or tracker pages
 * (FND-FR-100 as amended), so the browser never offers install there.
 */

/** The app's identity. Never change it: a new id is a second app. */
export const MANIFEST_ID = '/?app=staff';
export const START_URL = '/launch?source=pwa';

export interface ManifestIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: 'image/png';
  readonly purpose?: 'any' | 'maskable' | 'monochrome';
}

/** Every icon file with its pixel size, so the tests can decode and check them. */
export const ICONS: readonly ManifestIcon[] = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  { src: '/icons/monochrome-96.png', sizes: '96x96', type: 'image/png', purpose: 'monochrome' },
  { src: '/icons/monochrome-512.png', sizes: '512x512', type: 'image/png', purpose: 'monochrome' },
];

export const APPLE_TOUCH_ICON = '/icons/apple-touch-icon-180.png';

/** The three surfaces a launcher can open directly (D-A7), resolved by `/launch/<surface>`. */
export const SHORTCUTS = [
  {
    name: 'Point of sale',
    short_name: 'POS',
    url: '/launch/pos',
    icon: '/icons/shortcut-pos-96.png',
  },
  {
    name: 'Orders',
    short_name: 'Orders',
    url: '/launch/orders',
    icon: '/icons/shortcut-orders-96.png',
  },
  {
    name: 'Kitchen display',
    short_name: 'Kitchen',
    url: '/launch/kds',
    icon: '/icons/shortcut-kds-96.png',
  },
] as const;

/** Title-bar and splash colour: the default palette's light page background. */
export const THEME_LIGHT = PALETTE_HEX[DEFAULT_BUSINESS_PALETTE].light.background;
export const THEME_DARK = PALETTE_HEX[DEFAULT_BUSINESS_PALETTE].dark.background;

export function buildManifest(appName: string) {
  return {
    id: MANIFEST_ID,
    name: appName,
    short_name: appName,
    description: 'Point of sale, orders and kitchen display',
    start_url: START_URL,
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: THEME_LIGHT,
    theme_color: THEME_LIGHT,
    icons: ICONS,
    shortcuts: SHORTCUTS.map((s) => ({
      name: s.name,
      short_name: s.short_name,
      url: s.url,
      icons: [{ src: s.icon, sizes: '96x96', type: 'image/png' }],
    })),
    prefer_related_applications: false,
  };
}

/** Background colour for a palette and mode, for the runtime theme-color meta. */
export function themeColorFor(palette: string | undefined, dark: boolean): string {
  const set =
    PALETTE_HEX[(palette ?? DEFAULT_BUSINESS_PALETTE) as keyof typeof PALETTE_HEX] ??
    PALETTE_HEX[DEFAULT_BUSINESS_PALETTE];
  return dark ? set.dark.background : set.light.background;
}

/**
 * The guest app's identity (CX3, consumer-pages-plan v2 §12.4, the per-host
 * manifest of domains-plan D3). Served only on the guest host, where the
 * same `/manifest.webmanifest` URL answers with this one, so the installed
 * app is the customer hub, never the staff app. Never change the id.
 */
export const GUEST_MANIFEST_ID = '/?app=guest';
export const GUEST_START_URL = '/?source=pwa';

/** The guest app's launcher shortcut: the orders list. */
export const GUEST_SHORTCUTS = [
  {
    name: 'Your orders',
    short_name: 'Orders',
    url: '/account/orders?source=pwa',
    icon: '/icons/shortcut-orders-96.png',
  },
] as const;

export function buildGuestManifest(appName: string) {
  return {
    id: GUEST_MANIFEST_ID,
    name: appName,
    short_name: appName,
    description: 'Your places, orders and account',
    start_url: GUEST_START_URL,
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: THEME_LIGHT,
    theme_color: THEME_LIGHT,
    icons: ICONS,
    shortcuts: GUEST_SHORTCUTS.map((s) => ({
      name: s.name,
      short_name: s.short_name,
      url: s.url,
      icons: [{ src: s.icon, sizes: '96x96', type: 'image/png' }],
    })),
    prefer_related_applications: false,
  };
}
