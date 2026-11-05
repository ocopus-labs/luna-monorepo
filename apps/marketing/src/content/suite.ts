import { BRAND } from '../lib/config';
import type { Pillar } from './claims';

/**
 * The parts of the product, in menu order (landing v3 §2.2, copy deck §1). One
 * source for the Product mega-menu, the /product grid, the pillar pages and
 * the pillar eyebrows; the claims behind each come from `claims.ts` by
 * `pillar`. Icons are Lucide names (design §5.6); never an "AI" glyph.
 */
export interface SuitePillar {
  readonly id: Pillar;
  readonly title: string;
  /** The one line under the title in the mega-menu. */
  readonly menuLine: string;
  /** Lucide icon name. */
  readonly icon: string;
  /** The pillar page (built in LP-4). */
  readonly href: string;
  readonly order: number;
}

export const SUITE: readonly SuitePillar[] = [
  { id: 'sell', title: 'Sell', menuLine: 'Billing, kitchen, tables and online orders', icon: 'receipt', href: '/product/sell', order: 1 },
  { id: 'stock', title: 'Stock & purchasing', menuLine: 'Stock, suppliers, purchase orders and transfers', icon: 'boxes', href: '/product/stock', order: 2 },
  { id: 'accounts', title: 'Accounts & GST', menuLine: 'Books, GST returns, e-invoices and e-way bills', icon: 'book-open-check', href: '/product/accounts', order: 3 },
  { id: 'customers', title: 'Customers', menuLine: 'Customer book, loyalty, store credit and campaigns', icon: 'users-round', href: '/product/customers', order: 4 },
  { id: 'team', title: 'Team', menuLine: 'Roles, rota, attendance and commission', icon: 'id-card', href: '/product/team', order: 5 },
  { id: 'branches', title: 'Branches & HQ', menuLine: 'Every outlet, one owner view', icon: 'building-2', href: '/product/branches', order: 6 },
  { id: 'insights', title: `Ask ${BRAND.name}`, menuLine: 'An assistant that asks before it acts', icon: 'message-square-text', href: '/product/ask-luna', order: 7 },
];
