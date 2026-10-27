import type { IconName } from '@ocopus/ui';

/**
 * Registry icons for the icon names in `@ocopus/domain` `NAV_ITEMS` (the
 * domain keeps its original names; this maps them to `@ocopus/ui`'s
 * semantic icon names).
 */
const ICONS: Record<string, IconName> = {
  Award: 'loyalty',
  // Already a registry name (the assistant has no Lucide-era alias).
  assistant: 'assistant',
  // Device mode homes (NAT-04): the Captain floor and Owner home.
  'floor-plan': 'floor-plan',
  home: 'home',
  Banknote: 'cash',
  BookOpen: 'books',
  Bike: 'delivery',
  CalendarCheck: 'reservations',
  CalendarClock: 'scheduling',
  ChartLine: 'analytics',
  ChefHat: 'kitchen',
  ClipboardList: 'orders',
  Contact: 'customers',
  CreditCard: 'pos',
  FileChartColumn: 'reports',
  FileDown: 'exports',
  // RX-31: Finance › Receivables.
  HandCoins: 'receipts',
  // RX-48: Finance › Gift vouchers.
  Gift: 'gift',
  Hourglass: 'waiting',
  LayoutDashboard: 'dashboard',
  Megaphone: 'campaigns',
  Package: 'inventory',
  Receipt: 'receipts',
  // RX-49: Operations › Alterations.
  Ruler: 'alterations',
  ReceiptIndianRupee: 'tax',
  Settings: 'settings',
  Star: 'reviews',
  Table2: 'tables',
  TicketPercent: 'coupons',
  Users: 'team',
  UtensilsCrossed: 'menu',
  Wallet: 'payments',
};

export function navIcon(name: string): IconName {
  return ICONS[name] ?? 'dot';
}

export const NAV_ICON_NAMES = Object.keys(ICONS);
