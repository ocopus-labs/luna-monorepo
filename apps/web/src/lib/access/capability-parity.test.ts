import { describe, expect, it } from 'vitest';
import { parseBusinessContext, type BusinessContext } from '@ocopus/client-core';
import {
  FEATURE_REGISTRY,
  USER_ROLES,
  WAREHOUSE_FEATURES,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import { buildShellNav } from '$lib/nav/tenant-nav';
import { capabilitySetFor } from '$lib/testing/capability-set';
import { assistantAccess } from './assistant-access';
import { campaignsAccess } from './campaigns-access';
import { catalogAccess } from './catalog-access';
import { couponsAccess } from './coupons-access';
import { customersAccess } from './customers-access';
import { deliveryAccess } from './delivery-access';
import {
  booksAccess,
  drawerAccess,
  expensesAccess,
  exportsAccess,
  gstAccess,
  paymentsAccess,
  receivablesAccess,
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
import { load as homeLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/+page';
import { load as analyticsLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/analytics/+page';
import { load as reportsLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/reports/+page';
import { load as builderLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/reports/builder/+page';
import { load as salespeopleLoad } from '../../routes/(protected)/[business]/[slug]/dashboard/reports/salespeople/+page';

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
  /** RX-08: business type and kind; default restaurant store. */
  readonly type?: string;
  readonly kind?: string;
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
  // RX-08: a retail warehouse on Enterprise with every feature it may have
  // switched on: stock, catalog, team, expenses; no till, orders, payments,
  // drawer, customers or tables.
  warehouse: {
    tier: 'ENTERPRISE',
    planSlug: 'enterprise',
    enabledFeatures: [...WAREHOUSE_FEATURES],
    gst: true,
    type: 'retail',
    kind: 'warehouse',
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
        type: s.type ?? 'restaurant',
        ...(s.kind && { businessKind: s.kind }),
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
async function page(load: Load, context: BusinessContext, capabilities: UiCapabilitySet) {
  const parent = async () => ({ outcome: 'ok', context, capabilities, impersonatedBy: null });
  return load({ parent } as never);
}

async function surfaces(context: BusinessContext) {
  // What the API's capability endpoint returns for this persona.
  const set = capabilitySetFor(context);
  return {
    nav: buildShellNav(context, set),
    shell: {
      approvalAlerts: ordersAccess(context, set).approve,
      serviceCalls: serviceCallsAccess(set),
      clock: clockAccess(set),
      assistant: assistantAccess(context, set),
    },
    launch: launchAccess(context, set),
    pos: posAccess(context, set),
    stock: inventoryEnabled(set),
    orders: ordersAccess(context, set),
    kds: kdsAccess(set),
    tables: tablesAccess(context, set),
    delivery: deliveryAccess(context, set),
    payments: paymentsAccess(set),
    drawer: drawerAccess(set),
    expenses: expensesAccess(set),
    gst: gstAccess(context, set),
    // QA-F3 ACC-3: receivables (receipts MANAGER+ and ACCOUNTANT).
    receivables: receivablesAccess(set),
    exports: exportsAccess(context, set),
    books: booksAccess(set),
    catalog: catalogAccess(set),
    inventory: inventoryAccess(context, set),
    customers: customersAccess(set),
    loyalty: loyaltyAccess(context, set),
    customerLoyalty: customerLoyaltyAccess(set),
    coupons: couponsAccess(context, set),
    campaigns: campaignsAccess(context, set),
    settings: settingsAccess(context, set),
    team: teamAccess(context, set),
    schedule: scheduleAccess(set),
    home: await page(homeLoad as Load, context, set),
    analytics: await page(analyticsLoad as Load, context, set),
    reports: await page(reportsLoad as Load, context, set),
    builder: await page(builderLoad as Load, context, set),
    // RX-33: the salespeople report (MANAGER+ and ACCOUNTANT; never STAFF).
    salespeople: await page(salespeopleLoad as Load, context, set),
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
