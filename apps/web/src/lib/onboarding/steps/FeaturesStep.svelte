<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import {
    FEATURE_REGISTRY,
    FREE_PICK_SLUGS,
    TIER_ORDER,
    getFeatureTypeConfig,
    isDeferredFeature,
    verticalOf,
  } from '@ocopus/domain/browser';
  import {
    fetchFeatures,
    setFeature,
    toPresentedError,
    type BusinessFeatures,
    type PresentedError,
  } from '@ocopus/client-core';
  import { Alert, Badge, Button, Checkbox, ErrorState, Field, Skeleton } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import { pickList } from '$lib/billing/plan-features';
  import { featureCopy } from '../feature-copy';
  import type { Wizard } from '../wizard.svelte';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { featureLabel, tierLabel } from '$lib/settings/feature-labels';

  /**
   * Step 2 (PRD 02 §5.3, ONB-FR-09..12). The list comes only from
   * `GET …/features`; features above the owner's plan (which that endpoint
   * leaves out) are shown locked from the domain registry with their tier,
   * so an owner can see what an upgrade adds. On Free only the picks
   * (2 of coupons, reservations, expenses, plans v2) are counted.
   */
  interface Props {
    wizard: Wizard;
    canToggle: boolean;
    busy?: boolean;
  }

  let { wizard, canToggle, busy = $bindable(false) }: Props = $props();
  // The step remounts per business, so these are read once on purpose.
  // svelte-ignore state_referenced_locally
  const businessId = wizard.business!.id;
  // svelte-ignore state_referenced_locally
  const businessType = wizard.business!.type;

  let load = $state<
    | { status: 'loading' }
    | { status: 'error'; error: PresentedError }
    | { status: 'data'; data: BusinessFeatures }
  >({ status: 'loading' });
  let selected = $state<string[]>([]);
  let notice = $state<string | null>(null);
  let slotWarning = $state<string | null>(null);
  let results = $state<
    { slug: string; label: string; enabled: boolean; ok: boolean; message?: string }[] | null
  >(null);
  let reloading = $state(false);

  async function read() {
    try {
      const data = await fetchFeatures(browserStaffClient(), businessId);
      load = { status: 'data', data };
      selected = data.enabledFeatures.filter((f) => !data.coreFeatures.includes(f));
      wizard.features = [...data.enabledFeatures];
    } catch (error) {
      load = { status: 'error', error: toPresentedError(error) };
    }
  }

  $effect(() => {
    void read();
    // PRD 02 §9 edge case 4: re-read on focus, in case the plan changed in another tab.
    const onFocus = () => {
      if (load.status === 'data' && !busy && results === null) void read();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  });

  const data = $derived(load.status === 'data' ? load.data : null);
  const extras = $derived(data ? data.availableFeatures.filter((f) => !f.isCore) : []);
  // The registry's words for a feature in the UI language (the server's label in English).
  const labelOf = (slug: string) => featureLabel(slug, businessType);
  const andList = (labels: string[]) => labels.join(m.onboarding_list_and());

  /** Above-tier extras for this type, shown locked (minus features deferred at launch). */
  const locked = $derived.by(() => {
    if (!data) return [];
    const offered = new Set(data.availableFeatures.map((f) => f.slug));
    const cfg = getFeatureTypeConfig(businessType, wizard.business!.businessKind);
    return FEATURE_REGISTRY.filter(
      (f) =>
        cfg.availableFeatures.includes(f.slug) &&
        !offered.has(f.slug) &&
        !isDeferredFeature(f.slug) &&
        TIER_ORDER[f.minimumTier] > TIER_ORDER[data.tier],
    );
  });

  const showSlots = $derived(data?.tier === 'FREE');
  /** On Free only the picks count; tables, menu and team are unlimited. */
  const isPick = (slug: string) => showSlots && FREE_PICK_SLUGS.includes(slug);
  const slotsUsed = $derived(selected.filter(isPick).length);

  function dependenciesOf(slug: string): string[] {
    return [...(extras.find((f) => f.slug === slug)?.dependsOn ?? [])];
  }
  function dependentsOf(slug: string): string[] {
    return extras.filter((f) => f.dependsOn.includes(slug)).map((f) => f.slug);
  }

  function toggle(slug: string, on: boolean) {
    notice = null;
    slotWarning = null;
    if (!data) return;
    if (on) {
      const adding = [
        slug,
        ...dependenciesOf(slug).filter(
          (d) => !selected.includes(d) && !data.coreFeatures.includes(d),
        ),
      ];
      const picks = adding.filter(isPick).length;
      if (showSlots && picks > 0 && slotsUsed + picks > data.extraSlots) {
        slotWarning = m.onboarding_feat_slots_full({
          slots: data.extraSlots,
          picks: pickList(businessType),
        });
        return;
      }
      selected = [...selected, ...adding.filter((a) => !selected.includes(a))];
      if (adding.length > 1) {
        notice = m.onboarding_feat_cascade_on({
          names: andList(adding.slice(1).map(labelOf)),
          feature: labelOf(slug),
        });
      }
    } else {
      const removing = [slug, ...dependentsOf(slug).filter((d) => selected.includes(d))];
      selected = selected.filter((s) => !removing.includes(s));
      if (removing.length > 1) {
        notice = m.onboarding_feat_cascade_off({
          names: andList(removing.slice(1).map(labelOf)),
          feature: labelOf(slug),
        });
      }
    }
  }

  function summaryFor(enabled: readonly string[], core: readonly string[]): string {
    const count = enabled.filter((f) => !core.includes(f)).length;
    return count === 0 ? m.onboarding_feat_core_only() : m.onboarding_feat_extras_on({ count });
  }

  /** ONB-FR-11: disables first, then enables, one call at a time; then re-read. */
  export async function submit(): Promise<void> {
    if (!data) return;
    if (!canToggle) {
      await wizard.complete(summaryFor(data.enabledFeatures, data.coreFeatures), {
        selectedFeatures: [...data.enabledFeatures],
      });
      return;
    }
    busy = true;
    const serverExtras = data.enabledFeatures.filter((f) => !data.coreFeatures.includes(f));
    // A dependent goes before its dependency when disabling, and after it when enabling.
    const toDisable = serverExtras
      .filter((f) => !selected.includes(f))
      .sort((a, b) => dependenciesOf(b).length - dependenciesOf(a).length);
    const toEnable = selected
      .filter((f) => !serverExtras.includes(f))
      .sort((a, b) => dependenciesOf(a).length - dependenciesOf(b).length);
    const done: NonNullable<typeof results> = [];
    let enabledNow: readonly string[] = data.enabledFeatures;
    for (const [list, enable] of [
      [toDisable, false],
      [toEnable, true],
    ] as const) {
      for (const slug of list) {
        if (enable === enabledNow.includes(slug)) continue; // a cascade already did it
        try {
          enabledNow = await setFeature(browserStaffClient(), businessId, slug, enable);
          done.push({ slug, label: labelOf(slug), enabled: enable, ok: true });
        } catch (error) {
          done.push({
            slug,
            label: labelOf(slug),
            enabled: enable,
            ok: false,
            message: toPresentedError(error).message,
          });
        }
      }
    }
    await read();
    busy = false;
    if (done.some((r) => !r.ok)) {
      results = done;
      return;
    }
    const after = load.status === 'data' ? load.data : data;
    await wizard.complete(summaryFor(after.enabledFeatures, after.coreFeatures), {
      selectedFeatures: [...after.enabledFeatures],
    });
  }

  async function continueWithApplied() {
    const after = load.status === 'data' ? load.data : null;
    if (!after) return;
    results = null;
    await wizard.complete(summaryFor(after.enabledFeatures, after.coreFeatures), {
      selectedFeatures: [...after.enabledFeatures],
    });
  }
</script>

{#if load.status === 'loading'}
  <div class="flex flex-col gap-3" aria-busy="true" aria-label={m.onboarding_feat_loading()}>
    <Skeleton class="h-5 w-40" />
    {#each [0, 1, 2, 3, 4] as i (i)}
      <div class="flex items-start gap-3 border-b py-4">
        <Skeleton class="size-5 rounded-md" />
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-32" /><Skeleton class="h-3.5 w-64" />
        </div>
      </div>
    {/each}
  </div>
{:else if load.status === 'error'}
  <ErrorState
    title={m.onboarding_feat_load_failed()}
    message={load.error.message}
    retrying={reloading}
    onRetry={async () => {
      reloading = true;
      load = { status: 'loading' };
      await read();
      reloading = false;
    }}
  />
{:else if data}
  <div class="flex flex-col gap-6">
    {#if results}
      <Alert tone="warning" title={m.onboarding_feat_partial_title()}>
        <ul class="mt-1 flex flex-col gap-1.5">
          {#each results as r (r.slug)}
            <li class="flex items-start gap-2">
              {#if r.ok}
                <Icon name="check-circle" class="mt-0.5 size-4 shrink-0 text-success" />
                <span
                  >{r.enabled
                    ? m.onboarding_feat_turned_on({ label: r.label })
                    : m.onboarding_feat_turned_off({ label: r.label })}</span
                >
              {:else}
                <Icon name="x-circle" class="mt-0.5 size-4 shrink-0 text-destructive" />
                <span><span class="font-medium">{r.label}:</span> {r.message}</span>
              {/if}
            </li>
          {/each}
        </ul>
        {#snippet actions()}
          <Button size="sm" variant="outline" onclick={() => ((results = null), submit())}
            >{m.common_retry()}</Button
          >
          <Button size="sm" variant="ghost" onclick={continueWithApplied}
            >{m.onboarding_feat_continue_applied()}</Button
          >
        {/snippet}
      </Alert>
    {/if}

    {#if !canToggle}
      <Alert tone="info" role="none">
        {m.onboarding_feat_owner_only()}
      </Alert>
    {/if}

    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>{m.onboarding_feat_always()}</span>
        {#each data.coreFeatures as slug (slug)}
          <Badge tone="neutral">{featureLabel(slug, businessType)}</Badge>
        {/each}
      </div>
      {#if showSlots}
        <p class="text-sm text-muted-foreground tabular-nums" aria-live="polite">
          <RichText
            text={m.onboarding_feat_picks_used_line({
              count: slot('count'),
              picks: pickList(businessType),
            })}
            >{#snippet part()}<span class="font-medium text-foreground"
                >{m.onboarding_feat_picks_used({ used: slotsUsed, slots: data.extraSlots })}</span
              >{/snippet}</RichText
          >
        </p>
      {/if}
    </div>

    {#if slotWarning}
      <Alert tone="warning">
        {slotWarning}
        <Button variant="link" size="sm" href="/dashboard/billing"
          >{m.onboarding_see_plans()}</Button
        >
      </Alert>
    {:else if notice}
      <Alert tone="info">{notice}</Alert>
    {/if}

    <ul class="flex flex-col divide-y border-y">
      {#each extras as feature (feature.slug)}
        {@const on = selected.includes(feature.slug)}
        <li class="py-3.5">
          <Field.Root
            orientation="horizontal"
            class="flex-nowrap items-start"
            disabled={!canToggle || busy}
          >
            <Checkbox
              class="mt-0.5"
              checked={on}
              onCheckedChange={(v) => toggle(feature.slug, v === true)}
            />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex flex-wrap items-center gap-2">
                <Field.Label>{labelOf(feature.slug)}</Field.Label>
                {#if isPick(feature.slug)}<Badge tone="neutral"
                    >{m.onboarding_feat_free_pick()}</Badge
                  >{/if}
              </span>
              <Field.Description>
                {featureCopy(
                  feature.slug,
                  feature.description,
                  verticalOf(businessType),
                )}{#if feature.dependsOn.length}<span class="px-1" aria-hidden="true">·</span
                  >{m.onboarding_feat_needs({
                    names: feature.dependsOn.map(labelOf).join(', '),
                  })}{/if}
              </Field.Description>
            </div>
          </Field.Root>
        </li>
      {/each}
      {#each locked as feature (feature.slug)}
        <li class="flex items-start gap-3 py-3.5">
          <span
            class="mt-0.5 size-5 shrink-0 rounded-md border border-dashed border-input"
            aria-hidden="true"
          ></span>
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="text-sm font-medium text-muted-foreground"
              >{featureLabel(feature.slug, businessType)}</span
            >
            <span class="text-sm text-muted-foreground"
              >{featureCopy(feature.slug, feature.description, verticalOf(businessType))}</span
            >
          </div>
          <div class="flex shrink-0 flex-col items-end gap-1">
            <Badge tone="outline">{tierLabel(feature.minimumTier)}</Badge>
            <Button variant="link" size="sm" href="/dashboard/billing"
              >{m.onboarding_see_plans()}</Button
            >
          </div>
        </li>
      {/each}
    </ul>
    <p class="text-sm text-muted-foreground">
      {m.onboarding_feat_change_later()}
    </p>
  </div>
{/if}
