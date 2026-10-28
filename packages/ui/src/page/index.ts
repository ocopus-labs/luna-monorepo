/**
 * Page parts for the five archetypes (Overview, Report, List, Detail,
 * Settings form) in docs/frontend/design/archetypes.md. Every staff, HQ and
 * admin page is built from these plus `DataTable`; "How to build a page" in
 * that doc has a snippet per archetype.
 */
export { default as PageHeader } from './PageHeader.svelte';
export { default as KpiGrid } from './KpiGrid.svelte';
export { default as Kpi, type KpiAction, type KpiDelta } from './Kpi.svelte';
export { default as MiniBar, type MiniSegment } from './MiniBar.svelte';
export { default as Section } from './Section.svelte';
export { default as Cell } from './Cell.svelte';
export { default as PageEmpty, type PageEmptyAction } from './PageEmpty.svelte';
export { default as BucketBar, type Bucket } from './BucketBar.svelte';
export { default as FilterBar } from './FilterBar.svelte';
export { default as FactList, type Fact } from './FactList.svelte';
export { default as ActionList, type ActionItem } from './ActionList.svelte';
export { default as SettingsGroup } from './SettingsGroup.svelte';
export { default as SettingRow } from './SettingRow.svelte';
export { default as FormFooter } from './FormFooter.svelte';
export { default as TableSkeleton, type SkeletonColumn } from './TableSkeleton.svelte';
export { default as ListSkeleton } from './ListSkeleton.svelte';
export { default as FormSkeleton } from './FormSkeleton.svelte';
export {
  allZero,
  cellMoneyText,
  countText,
  currencySymbol,
  deltaText,
  foldRows,
  isZero,
  minorDigits,
  moneyText,
  namesText,
  toNumber,
  type Delta,
  type MoneyText,
  type MoneyTextOptions,
} from './format';
export { TILE_MIN, kpiGridLayout, type KpiLayout, type KpiLayoutInput } from './kpi-layout';
