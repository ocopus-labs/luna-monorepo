<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import type { SectionState } from '@ocopus/client-core';
  import { ErrorState } from '@ocopus/ui';
  import { offlineState, savedClock } from '$lib/offline/status.svelte';
  import { m } from '@ocopus/i18n/messages';
  import StateNotice from './StateNotice.svelte';

  /**
   * Renders exactly one §6.1 state for an independently loaded section
   * (PRD 00 `FND-FR-34/35`, GAPS-13): a structure-mirroring skeleton while
   * loading, the error with Retry (keeping stale rows when there are some),
   * forbidden, feature-disabled, plan-required, empty, or the data. A failed
   * or forbidden load is never drawn as empty.
   */
  interface Props {
    state: SectionState<T>;
    /**
     * What the section holds, for the copy ("items", "categories"). Pass the
     * translated word (`m.inv_noun_items()`): it is placed into a sentence per
     * language (`section_*`).
     */
    noun: string;
    onRetry?: () => void;
    retrying?: boolean;
    loading: Snippet;
    empty: Snippet;
    data: Snippet<[T]>;
    /** Where an owner turns the feature on, when the feature is off. */
    featureHref?: string | null;
    featureLabel?: string;
    level?: 2 | 3;
    /** When this section's saved copy was written (offline label); default: the shell's. */
    savedAt?: number | null;
  }

  let {
    state,
    noun,
    onRetry,
    retrying = false,
    loading,
    empty,
    data,
    featureHref = null,
    featureLabel,
    level = 2,
    savedAt,
  }: Props = $props();

  // OFF-04b: offline, a section with saved data shows it ("saved 10:42"),
  // and one without shows the neutral "not saved on this device yet"
  // (ErrorState does that by itself under the shell's offline view).
  const offline = $derived(offlineState.active);
  const savedLabel = $derived(
    savedClock(savedAt === undefined ? offlineState.savedAt : savedAt, offlineState.timeZone),
  );
</script>

{#if state.status === 'loading'}
  <div aria-busy="true" aria-live="polite">
    <span class="sr-only">{m.section_loading({ noun })}</span>
    {@render loading()}
  </div>
{:else if state.status === 'error' && offline && state.stale !== undefined}
  <div class="flex flex-col gap-3" data-section-saved>
    <p class="text-xs text-muted-foreground" data-saved-label>
      {savedLabel ? m.section_saved_at({ time: savedLabel }) : m.section_saved_device()}
    </p>
    {#if Array.isArray(state.stale) && state.stale.length === 0}
      {@render empty()}
    {:else}
      {@render data(state.stale)}
    {/if}
  </div>
{:else if state.status === 'error'}
  <div class="flex flex-col gap-6">
    <ErrorState
      {level}
      title={m.section_error_title({ noun })}
      message={state.error.message}
      {onRetry}
      {retrying}
      class="items-start text-left"
    />
    {#if state.stale !== undefined}{@render data(state.stale)}{/if}
  </div>
{:else if state.status === 'forbidden'}
  <StateNotice
    {level}
    icon="forbidden"
    title={m.section_forbidden_title({ noun })}
    body={m.section_forbidden_body()}
  />
{:else if state.status === 'feature-disabled'}
  <StateNotice
    {level}
    icon="lock"
    title={m.section_feature_off_title({ feature: featureLabel ?? m.section_feature_default() })}
    body={featureHref
      ? m.section_feature_off_owner()
      : m.section_feature_off_ask()}
    href={featureHref}
    action={m.section_open_settings()}
  />
{:else if state.status === 'plan-required'}
  <StateNotice
    {level}
    icon="lock"
    title={m.section_plan_title()}
    body={state.error.message}
    href="/dashboard/billing"
    action={m.section_see_plans()}
  />
{:else if state.status === 'empty'}
  {@render empty()}
{:else}
  {@render data(state.data)}
{/if}
