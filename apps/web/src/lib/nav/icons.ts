import type { Component } from 'svelte';
import Award from '@lucide/svelte/icons/award';
import Banknote from '@lucide/svelte/icons/banknote';
import Bike from '@lucide/svelte/icons/bike';
import CalendarCheck from '@lucide/svelte/icons/calendar-check';
import CalendarClock from '@lucide/svelte/icons/calendar-clock';
import ChartLine from '@lucide/svelte/icons/chart-line';
import ChefHat from '@lucide/svelte/icons/chef-hat';
import ClipboardList from '@lucide/svelte/icons/clipboard-list';
import Contact from '@lucide/svelte/icons/contact';
import CreditCard from '@lucide/svelte/icons/credit-card';
import FileChartColumn from '@lucide/svelte/icons/file-chart-column';
import Hourglass from '@lucide/svelte/icons/hourglass';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Megaphone from '@lucide/svelte/icons/megaphone';
import Package from '@lucide/svelte/icons/package';
import Receipt from '@lucide/svelte/icons/receipt';
import Settings from '@lucide/svelte/icons/settings';
import Sparkles from '@lucide/svelte/icons/sparkles';
import Star from '@lucide/svelte/icons/star';
import Table2 from '@lucide/svelte/icons/table-2';
import TicketPercent from '@lucide/svelte/icons/ticket-percent';
import Users from '@lucide/svelte/icons/users';
import UtensilsCrossed from '@lucide/svelte/icons/utensils-crossed';
import Wallet from '@lucide/svelte/icons/wallet';
import Circle from '@lucide/svelte/icons/circle';

type Icon = Component<{ class?: string }>;

/** Lucide components for the icon names in `@ocopus/domain` `NAV_ITEMS`. */
const ICONS: Record<string, Icon> = {
  Award,
  Banknote,
  Bike,
  CalendarCheck,
  CalendarClock,
  ChartLine,
  ChefHat,
  ClipboardList,
  Contact,
  CreditCard,
  FileChartColumn,
  Hourglass,
  LayoutDashboard,
  Megaphone,
  Package,
  Receipt,
  Settings,
  Sparkles,
  Star,
  Table2,
  TicketPercent,
  Users,
  UtensilsCrossed,
  Wallet,
};

export function navIcon(name: string): Icon {
  return ICONS[name] ?? Circle;
}

export const NAV_ICON_NAMES = Object.keys(ICONS);
