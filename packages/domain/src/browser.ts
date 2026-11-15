/**
 * `@ocopus/domain/browser`: everything a client bundle may ship (TAURI-01,
 * tauri-offline-brief §3.2). It is the main entry minus the capability
 * manifest (`generated/capabilities.json`) and the code that evaluates it
 * (`can()`, the route table, `resolveNav`, `setupCapabilities`, the UI
 * capability map). Clients read the evaluated set from
 * `GET /business/:businessId/capabilities` instead (`uiCapabilities`).
 *
 * Types from the server-only modules are re-exported as types only, so
 * nothing from them reaches a bundle. `test/browser-entry.test.ts` keeps
 * this file's import graph off the manifest.
 */
export * from './roles';
export * from './business-types';
export * from './feature-registry';
export * from './business-kinds';
export * from './business-location';
export * from './resource-labels';
export * from './verticals';
export * from './orders';
export * from './order-flow';
export * from './table-flow';
export * from './floor-plan';
export * from './payments';
export * from './receivables';
export * from './dues-reminders';
export * from './stored-value';
export * from './alterations';
export * from './estimates';
export * from './statuses';
export * from './misc';
export * from './legal';
export * from './retention';
export * from './ids';
export * from './mcp-scopes';
export * from './launch-config';
export * from './pos-layout';
export * from './salesperson';
export * from './errors';
export * from './nav';
export * from './onboarding';
export {
  GST_INDIA_RETIRED_RATES,
  GST_INDIA_RATES_EFFECTIVE,
  isCurrentGstIndiaRate,
  needsGstRateReview,
  gstIndiaRateChoices,
} from './gst-india-rates';
export { GST_INDIA_RATES, type GstIndiaRate } from './gst-india-rates';
export * from './palettes';
export * from './color';
export * from './storefront-theme';
export * from './storefront';
export * from './storefront-home';
export * from './guest-paths';
export * from './eta-window';
export * from './delivery';
export * from './delivery-rules';
export * from './delivery-rider';
export * from './reviews';
export * from './guest-notify';
export * from './online-booking';
export * from './menu-translations';
export * from './catalog-needs-price';
export * from './catalog-sizes';
export * from './starter-library/offer';
export * from './preferences';
export * from './tables';
export * from './floor-geometry';
export * from './settings';
export * from './split-bill';
export * from './team';
export * from './finance';
export * from './inventory';
export * from './customers';
export * from './loyalty-rate';
export * from './campaigns';
export * from './billing';
export * from './display';
export * from './assistant';
export * from './api-keys';
export * from './invoice-number';
export * from './gstin';
export * from './fssai';
export * from './accounting';
export * from './stock-transfers';
export * from './replenishment';
export * from './central-purchasing';
export * from './aggregators';
export * from './service-requests';
export * from './daily-summary';
export * from './einvoice-deadline';
export * from './einvoice-irp';
export * from './bulk-import';
export * from './eway-bill';
export * from './gstr2b';
export * from './devices';
export * from './native-auth';
export * from './push';
export * from './remote-approval';
export * from './read-layer';
export * from './change-feed';
export * from './canonical';
export * from './offline-grant';
export * from './offline-commands';
export * from './offline-approval';
export * from './order-approval';
export * from './offline-reducer';
export * from './order-line-split';
export * from './pricing';
export * from './catalog-variants';
export * from './catalog-delta';
export * from './offline-clock';
export * from './hub';
export * from './hub-runtime';
export * from './sync-receipt';
export * from './media';
export * from './client-telemetry';
export * from './incidents';
export * from './privacy-requests';
export * from './product-events';
export * from './product-flags';
export * from './privacy-scrub';
export * from './ui-capability-set';
export type * from './capabilities';
export type * from './can';
export type * from './nav-capabilities';
export type * from './ui-capabilities';
export * from './product-suggestion';
