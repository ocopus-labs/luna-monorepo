// Moved to `@ocopus/domain` (OFF-03a, offline-write-brief §3.8) so a device
// and the server compute the same totals from the same menu revision.
// Re-exported here so existing imports keep working.
export {
  operatorPaysTax,
  priceOrder,
  lineTaxInfo,
  toPricingLines,
  businessPricingSettings,
  withTaxRules,
} from '@ocopus/domain';
export type {
  PricingLine,
  TaxContext,
  PricingDiscount,
  PricingInput,
  PricedOrder,
} from '@ocopus/domain';
