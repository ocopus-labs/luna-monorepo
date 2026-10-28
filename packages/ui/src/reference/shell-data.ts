/**
 * Story data for the reference pages (UI-1): the Trendz Fashion demo chain
 * (9 outlets, a DC at Bhiwandi), shaped like the real API responses. Story
 * data is literal English on purpose; the page parts take every word as a
 * prop or through @ocopus/i18n.
 */
import type { RefNavGroup } from './RefShell.svelte';

export const HQ_BUSINESS = { name: 'Trendz Fashion', sub: 'Brand HQ · 9 outlets', initial: 'T' };
export const STORE_BUSINESS = { name: 'Trendz Andheri', sub: 'Store · Mumbai', initial: 'T' };
export const OWNER = { name: 'Rohan Mehta', email: 'rohan@trendz.in', initial: 'R' };
export const STAFF = { name: 'Priya Nair', email: 'priya@trendz.in', initial: 'P' };

export const HQ_NAV: RefNavGroup[] = [
  {
    items: [
      { label: 'Today', icon: 'dashboard' },
      { label: 'Outlets', icon: 'store' },
      { label: 'Compare', icon: 'analytics' },
    ],
  },
  {
    label: 'Products & stock',
    items: [
      { label: 'Catalog', icon: 'menu' },
      { label: 'Stock', icon: 'inventory' },
      { label: 'Replenish', icon: 'cart' },
      { label: 'Transfers', icon: 'transfer' },
    ],
  },
  {
    label: 'Buying & money',
    items: [
      { label: 'Purchasing', icon: 'receipts', active: true },
      { label: 'Suppliers', icon: 'customer' },
      { label: 'Profit & loss', icon: 'books' },
    ],
  },
  {
    label: 'Brand',
    items: [
      { label: 'Team', icon: 'team' },
      { label: 'Settings', icon: 'settings' },
    ],
  },
];

export function storeNav(active: string): RefNavGroup[] {
  const groups: RefNavGroup[] = [
    { items: [{ label: 'Dashboard', icon: 'dashboard' }] },
    {
      label: 'Selling',
      items: [
        { label: 'POS', icon: 'pos' },
        { label: 'Orders', icon: 'orders' },
        { label: 'Alterations', icon: 'alterations' },
      ],
    },
    {
      label: 'Products & stock',
      items: [
        { label: 'Products', icon: 'menu' },
        { label: 'Stock', icon: 'inventory' },
      ],
    },
    { label: 'Customers', items: [{ label: 'Customers', icon: 'customers' }] },
    {
      label: 'Money',
      items: [
        { label: 'Payments', icon: 'payments' },
        { label: 'Cash drawer', icon: 'cash' },
        { label: 'Expenses', icon: 'receipts' },
        { label: 'GST', icon: 'tax' },
      ],
    },
    { items: [{ label: 'Settings', icon: 'settings' }] },
  ];
  return groups.map((g) => ({
    ...g,
    items: g.items.map((i) => ({ ...i, active: i.label === active })),
  }));
}
