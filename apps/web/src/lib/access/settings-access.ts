import type { BusinessContext } from '@ocopus/client-core';
import {
  OWNER_ROLES,
  uiCapabilities,
  type AreaCapabilityId,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import type { SectionAccess, SettingsAccess, SettingsSectionId } from '$lib/settings/access';

/**
 * Settings capabilities (PRD 16 §2, SET-FR-01/03), read from the caller's
 * evaluated capability set (`settings.*`), so every flag matches the API's
 * own guards (`@BusinessRoles`, `@RequireBusinessFeature`, plan, grace). A
 * section is listed when its read route allows the caller; its form is
 * editable when its write route does.
 */
export function settingsAccess(context: BusinessContext, set: UiCapabilitySet): SettingsAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const section = (read: AreaCapabilityId, write: AreaCapabilityId = read): SectionAccess => {
    const r = caps.result(read);
    return r.allowed
      ? { read: true, reason: null, write: allowed(write) }
      : { read: false, reason: r.reason, write: false };
  };
  const isOwner = (OWNER_ROLES as readonly string[]).includes(context.role);

  const general = section('settings.general');
  // The palette is owners only (ROLE_REQUIRED for managers), on the same route.
  const appearance: SectionAccess =
    general.read && isOwner
      ? { read: true, reason: null, write: true }
      : { read: false, reason: general.read ? 'role' : general.reason, write: false };

  const kitchen = section('settings.kitchen.read', 'settings.kitchen.write');
  const kitchenWriteCheck = caps.result('settings.kitchen.write');
  const loyaltyWriteCheck = caps.result('settings.loyalty.write');
  const graceReadOnly =
    (kitchen.read && !kitchenWriteCheck.allowed && kitchenWriteCheck.reason === 'grace_readonly') ||
    (!loyaltyWriteCheck.allowed && loyaltyWriteCheck.reason === 'grace_readonly');

  const apiKeys = section('settings.apiKeys.read', 'settings.apiKeys.write');
  const apiPlan = context.subscription?.planFeatures?.api === true;

  const sections: Record<SettingsSectionId, SectionAccess> = {
    general,
    appearance,
    hours: general,
    // The owner's daily summary (restroiq-gaps-brief §1.8): MANAGER+ only,
    // since it carries sales; STAFF never see it (the API 403s them too).
    notifications: section('settings.notifications.read', 'settings.notifications.write'),
    'payment-methods': general,
    credentials: section('settings.credentials.read', 'settings.credentials.write'),
    payments: section('settings.payments.read', 'settings.payments.write'),
    tax: section('settings.tax.read', 'settings.tax.write'),
    'online-ordering': section('settings.onlineOrdering.read', 'settings.onlineOrdering.write'),
    // CX6: Online store › Delivery, on the same route with `delivery` on (MANAGER+).
    delivery: section('settings.delivery.read', 'settings.delivery.write'),
    // CX12: Settings › Online bookings (owners and managers, `reservations` on).
    'online-bookings': section('settings.onlineBooking.read', 'settings.onlineBooking.write'),
    // GC3: the guest pages' look (STOREFRONT_EDITOR_ROLES: owners and managers).
    'guest-pages': section('settings.storefront.read', 'settings.storefront.write'),
    'kitchen-stations': kitchen,
    // CQ-22 (R-15): an explainer that links on; nothing to write here.
    printers: { ...general, write: false },
    // The public order board (BE-PUB-01): settings.display through the same
    // PATCH, MANAGER+; on every plan, not tied to the kds feature (D3).
    'order-board': general,
    // RX-14: the price-tag legal lines, through the same PATCH (MANAGER+);
    // listed for a shop only (restaurants don't print price tags).
    'price-tags':
      context.business.type === 'retail'
        ? general
        : { read: false, reason: 'feature_unavailable_for_type', write: false },
    loyalty: section('settings.loyalty.read', 'settings.loyalty.write'),
    // RX-21: automatic schemes, `promotions` on (GROWTH); managers up.
    promotions: section('settings.promotions.read', 'settings.promotions.write'),
    // MANAGER+ only (the read route admits every member; the write route is the gate).
    inventory: section('settings.inventory'),
    // AG-05: Swiggy/Zomato. Every member reads it (the POS sheet); MANAGER+ edits.
    'online-apps': section('settings.onlineApps'),
    // TAURI-03: paired app installs. MANAGER+ reads and manages them.
    devices: section('settings.devices.read', 'settings.devices.write'),
    // OFF-02b/c: offline selling on shared devices. Managers read (they work
    // within the caps); owners change it (the caps bound manager approvals).
    offline: section('settings.offline.read', 'settings.offline.write'),
    features: section('settings.features.read', 'settings.features.write'),
    'api-keys': apiKeys,
    // Every assistant role reads its own usage (AGENT_ROLES, `ai-assistant`);
    // owners also the whole business (brief §5.10). Nothing to write.
    'assistant-usage': section('settings.assistantUsage'),
    // Guests' privacy requests (compliance PR-4): owners and managers, who
    // answer them with the customer export and erase.
    'privacy-requests': section('settings.privacyRequests.read', 'settings.privacyRequests.write'),
    // RX-16: spreadsheet import (owners and managers; the API checks each
    // kind's feature: catalog for products, inventory for stock and suppliers).
    import: section('settings.import'),
    // RX-35: the brand this business belongs to (managers read; the owner
    // joins, changes HQ access, transfers or leaves).
    brand: section('settings.brand.read', 'settings.brand.write'),
    // Owners and managers read the plan; only owners change it (platform-admin §8).
    billing: section('settings.billing.read', 'settings.billing.write'),
  };

  const qr = section('settings.qrOrdering.read', 'settings.qrOrdering.write');

  return {
    role: context.role,
    isOwner,
    sections,
    identityWrite: allowed('settings.identity'),
    logoWrite: allowed('settings.logo'),
    defaultsWrite: general.write,
    credentialsVerify: allowed('settings.credentials.verify'),
    credentialsDelete: allowed('settings.credentials.delete'),
    qrOrdering: qr,
    typeChange: allowed('settings.typeChange'),
    apiKeysCreate: apiKeys.write && apiPlan,
    apiKeysPlan: apiPlan,
    graceReadOnly,
    readiness: allowed('settings.readiness'),
    taxRead: sections.tax.read,
    // Our GST invoices (BE-INV-09): owners and the accountant, read-only.
    billingInvoices: allowed('settings.billing.invoices'),
    // PUT is refused for an inactive business (no @AllowInactiveBusiness).
    billingDetailsWrite: allowed('settings.billing.details'),
    enabledFeatures: context.business.enabledFeatures,
  };
}
