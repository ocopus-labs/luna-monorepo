import type { BusinessContext } from '@ocopus/client-core';
import {
  businessRootRoute,
  businessRoute,
  can,
  OWNER_ROLES,
  type CapabilityReason,
  type RouteRef,
} from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { SectionAccess, SettingsAccess, SettingsSectionId } from '$lib/settings/access';

/**
 * Settings capabilities (PRD 16 §2, SET-FR-01/03), evaluated on the server
 * against the generated capability map so every flag matches the API's own
 * guards (`@BusinessRoles`, `@RequireBusinessFeature`, plan, grace). A section
 * is listed when its read route allows the caller; its form is editable when
 * its write route does.
 */
const b = businessRoute;

export function settingsAccess(context: BusinessContext): SettingsAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef, features: string[] = []) =>
    can(ctx, { route, features, write: route.method !== 'GET' });
  const section = (read: RouteRef, write: RouteRef, features: string[] = []): SectionAccess => {
    const r = check(read, features);
    return {
      read: r.allowed,
      reason: r.allowed ? null : (r.reason as CapabilityReason),
      write: r.allowed && check(write, features).allowed,
    };
  };
  const isOwner = (OWNER_ROLES as readonly string[]).includes(context.role);
  const settingsWrite = b('settings', 'PATCH');

  const general = section(settingsWrite, settingsWrite);
  // The palette is owners only (ROLE_REQUIRED for managers), on the same route.
  const appearance: SectionAccess =
    general.read && isOwner
      ? { read: true, reason: null, write: true }
      : { read: false, reason: general.read ? 'role' : general.reason, write: false };

  const kitchen = section(b('kitchen-stations'), b('kitchen-stations', 'POST'));
  const kitchenWriteCheck = check(b('kitchen-stations', 'POST'));
  const loyaltyWriteCheck = check(b('loyalty/settings', 'PUT'));
  const graceReadOnly =
    (kitchen.read && !kitchenWriteCheck.allowed && kitchenWriteCheck.reason === 'grace_readonly') ||
    (!loyaltyWriteCheck.allowed && loyaltyWriteCheck.reason === 'grace_readonly');

  const apiKeys = section(b('api-keys'), b('api-keys', 'POST'));
  const apiPlan = context.subscription?.planFeatures?.api === true;

  const sections: Record<SettingsSectionId, SectionAccess> = {
    general,
    appearance,
    hours: general,
    // The owner's daily summary (restroiq-gaps-brief §1.8): MANAGER+ only,
    // since it carries sales; STAFF never see it (the API 403s them too).
    notifications: section(
      b('notifications/daily-summary'),
      b('notifications/daily-summary', 'PUT'),
    ),
    'payment-methods': general,
    credentials: section(b('payment-credentials'), b('payment-credentials/:provider', 'PUT')),
    payments: section(b('qr/settings'), b('qr/settings', 'PUT')),
    tax: section(b('tax/settings'), b('tax/settings', 'PUT')),
    'online-ordering': section(b('online-ordering/settings'), b('online-ordering/settings', 'PUT')),
    'kitchen-stations': kitchen,
    // The public order board (BE-PUB-01): settings.display through the same
    // PATCH, MANAGER+; on every plan, not tied to the kds feature (D3).
    'order-board': general,
    loyalty: section(b('loyalty/settings'), b('loyalty/settings', 'PUT')),
    // MANAGER+ only (the read route admits every member; the write route is the gate).
    inventory: section(b('inventory/settings', 'PUT'), b('inventory/settings', 'PUT')),
    // AG-05: Swiggy/Zomato. Every member reads it (the POS sheet); MANAGER+ edits.
    'online-apps': section(b('settings/aggregators', 'PUT'), b('settings/aggregators', 'PUT')),
    features: section(b('features'), b('features/enable', 'POST')),
    'api-keys': apiKeys,
    // Every assistant role reads its own usage (AGENT_ROLES, `ai-assistant`);
    // owners also the whole business (brief §5.10). Nothing to write.
    'assistant-usage': section(b('agent/usage'), b('agent/usage')),
    // Owners and managers read the plan; only owners change it (platform-admin §8).
    billing: section(b('billing/subscription'), b('billing/checkout', 'POST')),
  };

  const qr = section(b('ordering/settings'), b('ordering/settings', 'PUT'), ['qr-ordering']);

  return {
    role: context.role,
    isOwner,
    sections,
    identityWrite: check(businessRootRoute('PATCH')).allowed,
    logoWrite: check(b('logo', 'PATCH')).allowed,
    defaultsWrite: general.write,
    credentialsVerify: check(b('payment-credentials/:provider/verify', 'POST')).allowed,
    credentialsDelete: check(b('payment-credentials/:provider', 'DELETE')).allowed,
    qrOrdering: qr,
    typeChange: check(b('features/preview-type-change', 'POST')).allowed,
    apiKeysCreate: apiKeys.write && apiPlan,
    apiKeysPlan: apiPlan,
    graceReadOnly,
    readiness: check(b('payment-credentials/readiness')).allowed,
    taxRead: sections.tax.read,
    // Our GST invoices (BE-INV-09): owners and the accountant, read-only.
    billingInvoices: check(b('billing/invoices')).allowed,
    // PUT is refused for an inactive business (no @AllowInactiveBusiness).
    billingDetailsWrite: check(b('billing/billing-details', 'PUT')).allowed,
    enabledFeatures: context.business.enabledFeatures,
  };
}
