/**
 * Restaurant-voiced one-liners for the features step, keyed by feature slug.
 * The registry's descriptions are generic across verticals; these say what a
 * restaurant, cafe, bar or food truck gets. A slug missing here falls back to
 * the registry text.
 */
const FEATURE_COPY: Readonly<Record<string, string>> = {
  tables: 'A floor plan of your tables, so staff can see who is seated where',
  menu: 'Your dishes, prices and categories, shared by the till and online orders',
  kds: 'Orders appear on a kitchen screen the moment they are placed',
  reservations: 'Take bookings and hold tables for the time guests arrive',
  'qr-ordering': 'Guests scan a code on the table and order from their phone',
  inventory: 'Track stock of ingredients and get warned before you run out',
  expenses: 'Record purchases and bills so you know what each day really costs',
  loyalty: 'Reward regulars with points they can spend on their next visit',
  team: 'Give staff their own logins, with roles that limit what they can do',
  analytics: 'See your best sellers, busy hours and takings by day',
  delivery: 'Run your own deliveries, with zones, drivers and live status',
  scheduling: 'Plan shifts and see who is working when',
  'ai-assistant': 'Ask questions about your sales and stock in plain language',
};

export function featureCopy(slug: string, fallback: string): string {
  return FEATURE_COPY[slug] ?? fallback;
}
