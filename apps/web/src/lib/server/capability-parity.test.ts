import { describe, expect, it } from 'vitest';
import { parseBusinessContext, type BusinessContext } from '@ocopus/client-core';
import { FEATURE_REGISTRY, USER_ROLES } from '@ocopus/domain';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { assistantAccess } from './assistant-access';
import { campaignsAccess } from './campaigns-access';
import { catalogAccess } from './catalog-access';
import { couponsAccess } from './coupons-access';
import { customersAccess } from './customers-access';
import {
  drawerAccess,
  expensesAccess,
  exportsAccess,
  gstAccess,
  paymentsAccess,
} from './finance-access';
import { inventoryAccess, inventoryEnabled } from './inventory-access';
import { customerLoyaltyAccess, loyaltyAccess } from './loyalty-access';
import { kdsAccess, ordersAccess } from './orders-access';
import { posAccess } from './pos-access';
import { serviceCallsAccess } from './service-calls-access';
import { settingsAccess } from './settings-access';
import { tablesAccess } from './tables-access';
import { clockAccess, scheduleAccess, teamAccess } from './team-access';
import { launchAccess } from './launch';
import { load as homeLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/+page.server';
import { load as analyticsLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/analytics/+page.server';
import { load as reportsLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/reports/+page.server';
import { load as builderLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/reports/builder/+page.server';

/**
 * Persona parity (TAURI-01, tauri-offline-brief R1): every role, in each
 * business shape, gets exactly the nav, areas and actions it got before the
 * capability evaluation moved behind `GET /business/:id/capabilities`. The
 * snapshots under `__parity__/` were written by the pre-move code (the
 * `*-access.ts` maps calling `can()` directly); a diff here is a behaviour
 * change for that persona, so review it as one before updating (`-u`).
 */

const NOW = new Date('2026-10-13T00:00:00Z');
const FUTURE = '2026-11-01T00:00:00Z';

const ALL_FEATURES = FEATURE_REGISTRY.filter((f) => !f.planOnly).map((f) => f.slug);

interface Scenario {
  readonly tier: string;
  readonly planSlug: string;
  readonly enabledFeatures: readonly string[];
  readonly gst: boolean;
  readonly status?: string;
  readonly graceExpiresAt?: string;
}

const SCENARIOS: Record<string, Scenario> = {
  // A top plan with every feature switched on and GST registered.
  full: { tier: 'PRO', planSlug: 'pro', enabledFeatures: ALL_FEATURES, gst: true },
  // Free with its defaults: the core plus tables and menu, no GST.
  free: {
    tier: 'FREE',
    planSlug: 'free',
    enabledFeatures: ['pos', 'orders', 'customers', 'analytics', 'tables', 'menu'],
    gst: false,
  },
  // Downgraded to Free with the extras still on, inside the grace window.
  grace: {
    tier: 'FREE',
    planSlug: 'free',
    enabledFeatures: ALL_FEATURES,
    gst: true,
    graceExpiresAt: FUTURE,
  },
  // Suspended by the platform (the /launch route still reads it).
  suspended: {
    tier: 'GROWTH',
    planSlug: 'growth',
    enabledFeatures: ALL_FEATURES,
    gst: false,
    status: 'suspended',
  },
};

const ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
  USER_ROLES.ACCOUNTANT,
] as const;

function persona(s: Scenario, role: string): BusinessContext {
  return parseBusinessContext(
    {
      business: {
        id: 'b1',
        slug: 'spice-route',
        name: 'Spice Route',
        type: 'restaurant',
        status: s.status ?? 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        enabledFeatures: [...s.enabledFeatures],
        featureGraceExpiresAt: s.graceExpiresAt ?? null,
        settings: s.gst ? { tax: { enabled: true, regime: 'gst_india' } } : {},
      },
      userRole: role,
      billing: {
        planSlug: s.planSlug,
        planName: s.planSlug,
        tier: s.tier,
        entitled: 'paid',
        status: 'active',
        source: 'free',
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        compUntil: null,
        pastDueEndsAt: null,
        pendingPlanName: null,
        pendingPlanEffectiveAt: null,
        graceExpiresAt: s.graceExpiresAt ?? null,
      },
    } as never,
    NOW,
  );
}

type Load = (event: never) => unknown;
async function page(load: Load, context: BusinessContext) {
  const parent = async () => ({ outcome: 'ok', context, impersonatedBy: null });
  return load({ parent } as never);
}

async function surfaces(context: BusinessContext) {
  return {
    nav: buildShellNav(context),
    shell: {
      approvalAlerts: ordersAccess(context).approve,
      serviceCalls: serviceCallsAccess(context),
      clock: clockAccess(context),
      assistant: assistantAccess(context),
    },
    launch: launchAccess(context),
    pos: posAccess(context),
    stock: inventoryEnabled(context),
    orders: ordersAccess(context),
    kds: kdsAccess(context),
    tables: tablesAccess(context),
    payments: paymentsAccess(context),
    drawer: drawerAccess(context),
    expenses: expensesAccess(context),
    gst: gstAccess(context),
    exports: exportsAccess(context),
    catalog: catalogAccess(context),
    inventory: inventoryAccess(context),
    customers: customersAccess(context),
    loyalty: loyaltyAccess(context),
    customerLoyalty: customerLoyaltyAccess(context),
    coupons: couponsAccess(context),
    campaigns: campaignsAccess(context),
    settings: settingsAccess(context),
    team: teamAccess(context),
    schedule: scheduleAccess(context),
    home: await page(homeLoad as Load, context),
    analytics: await page(analyticsLoad as Load, context),
    reports: await page(reportsLoad as Load, context),
    builder: await page(builderLoad as Load, context),
  };
}

describe('persona parity: nav, areas and actions per role', () => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    for (const role of ROLES) {
      it(`${name} / ${role}`, async () => {
        const out = await surfaces(persona(scenario, role));
        await expect(`${JSON.stringify(out, null, 2)}\n`).toMatchFileSnapshot(
          `./__parity__/${name}.${role}.json`,
        );
      });
    }
  }
});
