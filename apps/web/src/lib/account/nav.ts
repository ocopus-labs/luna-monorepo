import type { IconName } from '@ocopus/ui';

/**
 * The account area's nav (`/dashboard/*`). The sidebar, the bottom nav and
 * the More sheet all read this one list, so they can't disagree
 * (PRD 00 FND-FR-118/119 applied to the account shell).
 */
export interface AccountNavItem {
  readonly href: string;
  readonly label: string;
  /** Shorter label for the bottom nav. */
  readonly short?: string;
  readonly icon: IconName;
}

export interface AccountNavGroup {
  readonly id: string;
  readonly label: string | null;
  readonly items: readonly AccountNavItem[];
}

export const ACCOUNT_NAV: readonly AccountNavGroup[] = [
  {
    id: 'businesses',
    label: null,
    items: [{ href: '/dashboard', label: 'Businesses', short: 'Home', icon: 'businesses' }],
  },
  {
    id: 'account',
    label: 'Account',
    items: [
      { href: '/dashboard/settings', label: 'Profile', icon: 'profile' },
      { href: '/dashboard/security', label: 'Security', icon: 'security' },
      { href: '/dashboard/notifications', label: 'Notifications', icon: 'bell' },
      { href: '/dashboard/privacy', label: 'Privacy and data', short: 'Privacy', icon: 'privacy' },
    ],
  },
  {
    id: 'billing',
    label: 'Billing',
    items: [
      { href: '/dashboard/billing', label: 'Plan and billing', short: 'Billing', icon: 'billing' },
    ],
  },
];

/** Platform admins also get the admin console (pa06; the only admin entry for now). */
export const ADMIN_NAV_GROUP: AccountNavGroup = {
  id: 'platform',
  label: 'Platform',
  items: [{ href: '/admin', label: 'Platform admin', short: 'Admin', icon: 'security' }],
};

/** The app only (NAT-04): this install's mode and pairing. */
export const DEVICE_NAV_GROUP: AccountNavGroup = {
  id: 'device',
  label: 'App',
  items: [
    { href: '/dashboard/device', label: 'This device', short: 'Device', icon: 'device-phone' },
  ],
};

export function accountNav(
  role: string | null | undefined,
  app = false,
): readonly AccountNavGroup[] {
  const groups = app ? [...ACCOUNT_NAV, DEVICE_NAV_GROUP] : ACCOUNT_NAV;
  return role === 'super_admin' ? [...groups, ADMIN_NAV_GROUP] : groups;
}

/** The three bottom-nav slots before More, most used first. */
export const ACCOUNT_BOTTOM_NAV: readonly string[] = [
  '/dashboard',
  '/dashboard/billing',
  '/dashboard/settings',
];

const ALL = [...ACCOUNT_NAV, DEVICE_NAV_GROUP].flatMap((g) => g.items);

/** Which nav item a path belongs to; the subscription result page sits under billing. */
export function activeAccountHref(pathname: string): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/dashboard') return '/dashboard';
  if (path.startsWith('/dashboard/subscriptions')) return '/dashboard/billing';
  // The device's printers (TAURI-05) belong to This device.
  if (path === '/device/printers' || path === '/device/offline-pin') return '/dashboard/device';
  const match = ALL.filter(
    (i) => i.href !== '/dashboard' && (path === i.href || path.startsWith(`${i.href}/`)),
  );
  return match[0]?.href ?? null;
}

export function bottomNavItems(): AccountNavItem[] {
  return ACCOUNT_BOTTOM_NAV.flatMap((href) => ALL.filter((i) => i.href === href));
}
