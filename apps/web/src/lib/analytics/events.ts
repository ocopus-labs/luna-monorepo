import type { SETTINGS_AREAS } from '@ocopus/domain/browser';

type SettingsArea = (typeof SETTINGS_AREAS)[number];

/** Settings route folder → the `settings_saved` area (product analytics). */
const AREAS: Readonly<Record<string, SettingsArea>> = {
  '': 'general',
  appearance: 'general',
  hours: 'general',
  billing: 'billing',
  tax: 'taxes',
  accounting: 'taxes',
  devices: 'devices',
  offline: 'offline',
  payments: 'payments',
  'payment-methods': 'payments',
  'guest-pages': 'guest_pages',
  'online-ordering': 'online_ordering',
  delivery: 'online_ordering',
  'online-bookings': 'online_ordering',
  'online-apps': 'online_ordering',
  'kitchen-stations': 'kitchen',
  'order-board': 'kitchen',
  notifications: 'notifications',
  'privacy-requests': 'privacy',
};

/** The settings area of a route id (`/(protected)/[business]/[slug]/settings/tax`). */
export function settingsArea(routeId: string | null): SettingsArea {
  const m = /\/settings(?:\/([^/]+))?/.exec(routeId ?? '');
  if (!m) return 'other';
  return AREAS[m[1] ?? ''] ?? 'other';
}
