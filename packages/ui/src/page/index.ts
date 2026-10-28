/**
 * Page parts (UI-1 drafts for the five archetypes in
 * docs/frontend/design/archetypes.md). UI-2 hardens these and moves pages
 * onto them; until then only the reference stories use them.
 */
export { default as PageHeader } from './PageHeader.svelte';
export { default as KpiGrid } from './KpiGrid.svelte';
export { default as Kpi, type KpiAction, type KpiDelta } from './Kpi.svelte';
export { default as MiniBar, type MiniSegment } from './MiniBar.svelte';
export { default as Section } from './Section.svelte';
export { default as Cell } from './Cell.svelte';
export { default as PageEmpty } from './PageEmpty.svelte';
export { default as BucketBar, type Bucket } from './BucketBar.svelte';
export { default as FilterBar } from './FilterBar.svelte';
export { default as FactList, type Fact } from './FactList.svelte';
export { default as ActionList, type ActionItem } from './ActionList.svelte';
export { default as SettingsGroup } from './SettingsGroup.svelte';
export { default as SettingRow } from './SettingRow.svelte';
export { default as FormFooter } from './FormFooter.svelte';
export { allZero, countText, moneyText, type MoneyText } from './format';
