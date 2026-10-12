import { can } from './can';
import type { SetupCapabilities, SetupCapabilityContext } from './onboarding';

/**
 * Server-only half of `onboarding.ts`: it evaluates against the generated
 * capability manifest, so it lives outside the browser entry
 * (`@ocopus/domain/browser`).
 */

const BIZ = '/api/v1/business/:businessId';

/**
 * The wizard's controls, each evaluated against the API route it calls
 * through the generated capability map. Server-side only (the manifest stays
 * out of browser bundles).
 */
export function setupCapabilities(
  ctx: SetupCapabilityContext,
): SetupCapabilities {
  const allowed = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string) =>
    can(ctx, { route: { method, path } }).allowed;
  return {
    editEssentials: allowed('PATCH', BIZ),
    editLogo: allowed('PATCH', `${BIZ}/logo`),
    toggleFeatures: allowed('POST', `${BIZ}/features/enable`),
    seedCatalog: allowed('POST', `${BIZ}/menu/seed-template`),
    // The tables step only shows with `tables` on; check the role list.
    createTables: can(
      { ...ctx, enabledFeatures: [...ctx.enabledFeatures, 'tables'] },
      { route: { method: 'POST', path: `${BIZ}/tables/bulk` } },
    ).allowed,
    savePaymentMethods: allowed('PATCH', `${BIZ}/settings`),
    saveUpi: allowed('PUT', `${BIZ}/qr/settings`),
    saveTax: allowed('PUT', `${BIZ}/tax/settings`),
    saveHours: allowed('PATCH', `${BIZ}/settings`),
    readCredentials: allowed('GET', `${BIZ}/payment-credentials`),
  };
}
