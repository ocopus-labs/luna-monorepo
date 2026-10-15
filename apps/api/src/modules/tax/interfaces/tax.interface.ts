// Moved to `@ocopus/domain` (OFF-03a) so the devices price with the same
// types; re-exported here so existing imports keep working.
export type {
  TaxRegime,
  GstConfig,
  VatConfig,
  SalesTaxConfig,
  TaxSettings,
  TaxCategoryConfig,
  RegimeConfig,
  TaxComponent,
  ItemTaxBreakdown,
  TaxBreakdown,
} from '@ocopus/domain';
export { DEFAULT_TAX_SETTINGS } from '@ocopus/domain';
