<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ApiError,
    changeBusinessType,
    fetchFeaturesView,
    formatDate,
    previewTypeChange,
    settingsKeys,
    swapFeatures,
    toPresentedError,
    toggleFeature,
    type TypeChangePreview,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    FEATURE_REGISTRY,
    FEATURE_TIERS,
    FREE_PICK_LIMIT,
    FREE_PICK_SLUGS,
    LAUNCH_CONFIG,
    featureGranted,
    getDependencies,
    getDependents,
    getFeatureBySlug,
    getFeatureTypeConfig,
    offeredBusinessTypes,
  } from '@ocopus/domain/browser';
  import { launchFlags } from '$lib/onboarding/essentials';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    Field,
    Icon,
    Input,
    RadioGroup,
    Select,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { publicEnv } from '$lib/env';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import { FEATURES_OWNERS } from '$lib/settings/access';
  import { PICK_SLUGS } from '$lib/billing/plan-features';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import {
    businessTypeLabel,
    featureDescription,
    featureLabel,
    tierLabel,
  } from '$lib/settings/feature-labels';
  import SectionError from '$lib/settings/SectionError.svelte';
  import AssistantSettings from '$lib/settings/AssistantSettings.svelte';

  /**
   * Settings › Features (PRD 16 §5.13, settings-brief §4.11, plans v2). Each
   * switch is its own confirmed action (D13): the dialog lists the cascade
   * first, and the nav and route gates follow without a reload. On Free the
   * picks (2 of coupons, reservations, expenses) are counted and a third
   * offers an atomic swap (BE-25); features above the plan are listed locked
   * with their tier ("Starter", "Growth", "Pro") and, for owners, a link to
   * the plans. Launch-deferred features and delivery (D5) are never listed.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const canToggle = $derived(access.sections.features.write);

  const features = createQuery(() => ({
    queryKey: settingsKeys.features(ws.businessId),
    queryFn: () => fetchFeaturesView(ws.client, ws.businessId),
    staleTime: 0,
  }));

  const HIDDEN = new Set<string>([...LAUNCH_CONFIG.deferredFeatures, 'delivery']);
  const label = (slug: string) => featureLabel(slug, ws.type);
  const list = (slugs: readonly string[]) => slugs.map(label).join(', ');
  /** "coupons, reservations, expenses": the Free picks, as a sentence reads them. */
  const pickList = () => PICK_SLUGS.map((s) => label(s).toLowerCase()).join(', ');

  const view = $derived(features.data ?? null);
  const enabled = $derived(new Set(view?.enabledFeatures ?? []));
  const core = $derived((view?.coreFeatures ?? []).filter((s) => !HIDDEN.has(s)));
  const optional = $derived(
    (view?.available ?? []).filter((f) => !f.isCore && !HIDDEN.has(f.slug)),
  );
  // Plan-only features (full analytics) have no switch: the plan grants them.
  // Unbuilt ones (`backed: false`, custom domain) aren't listed at all.
  const planOnly = FEATURE_REGISTRY.filter(
    (f) => f.planOnly && f.backed !== false && !HIDDEN.has(f.slug),
  );
  const included = $derived(
    view
      ? planOnly
          .filter((f) => featureGranted(view.tier, f.slug, undefined, view.grants))
          .map((f) => f.slug)
      : [],
  );
  const locked = $derived.by(() => {
    if (!view) return [];
    const offered = new Set(view.available.map((f) => f.slug));
    // Locked = above the plan. A type feature the API doesn't offer for
    // another reason (not built yet, `backed: false`) or that the plan
    // already grants is left out: "Part of Growth" on Enterprise is wrong
    // (QA HQ-5).
    const aboveThePlan = (s: string) =>
      getFeatureBySlug(s)?.backed !== false &&
      !featureGranted(view.tier, s, undefined, view.grants);
    return [
      ...getFeatureTypeConfig(ws.type, ws.businessKind).availableFeatures.filter(
        (s) => !offered.has(s) && !HIDDEN.has(s) && !core.includes(s) && aboveThePlan(s),
      ),
      ...planOnly.map((f) => f.slug).filter((s) => !included.includes(s)),
    ]
      .flatMap((s) => {
        const f = getFeatureBySlug(s);
        return f
          ? [
              {
                slug: s,
                label: label(s),
                description: featureDescription(s, f.description),
                tier: f.minimumTier,
              },
            ]
          : [];
      })
      .sort((a, b) => FEATURE_TIERS.indexOf(a.tier) - FEATURE_TIERS.indexOf(b.tier));
  });
  const free = $derived(view?.tier === 'FREE');
  /** On Free only the picks count (plans v2); paid plans have no limit. */
  const isPick = (slug: string) => free && FREE_PICK_SLUGS.includes(slug);
  const picksOn = $derived(PICK_SLUGS.filter((s) => enabled.has(s)));
  const pickLimit = $derived(
    view?.extraSlots && view.extraSlots < 999 ? view.extraSlots : FREE_PICK_LIMIT,
  );
  const picksUsed = $derived(view?.extraSlotsUsed ?? picksOn.length);
  const slotsFull = $derived(!!view && free && picksUsed >= pickLimit);
  const billingHref = $derived(`${ws.base}/billing`);

  /** A description as a sentence: the UI language's full stop when it has none. */
  const stop = (d: string) => (d && !/[.!?।]$/.test(d) ? `${d}${m.settings_full_stop()}` : d);
  const sentence = (d: string) => stop(d.trim());

  function describe(f: { slug: string; description: string; dependsOn: readonly string[] }) {
    const d = featureDescription(f.slug, f.description).trim();
    const bits = [stop(d)];
    const deps = f.dependsOn.filter((d) => !HIDDEN.has(d));
    if (deps.length) bits.push(m.settings_features_needs({ list: list(deps) }));
    return bits.filter(Boolean).join(' ');
  }

  // ── The confirm dialog ────────────────────────────────────────────────
  interface Pending {
    slug: string;
    enable: boolean;
    /** Swap: which enabled extra to replace. */
    swapFor: string;
    mode: 'confirm' | 'swap' | 'plan';
    message: string | null;
  }
  let pending = $state<Pending | null>(null);
  let dialogOpen = $state(false);
  let busy = $state(false);

  const turnsOn = $derived(
    pending?.enable ? getDependencies(pending.slug).filter((d) => !enabled.has(d)) : [],
  );
  const turnsOff = $derived(
    pending && !pending.enable ? getDependents(pending.slug).filter((d) => enabled.has(d)) : [],
  );
  const slotsNeeded = $derived(
    pending?.enable ? [pending.slug, ...turnsOn].filter(isPick).length : 0,
  );
  const swapOptions = $derived(
    pending
      ? (view?.enabledFeatures ?? [])
          .filter(
            (s) => isPick(s) && s !== pending!.slug && !getDependencies(pending!.slug).includes(s),
          )
          .map((s) => {
            const dependents = getDependents(s).filter((d) => enabled.has(d));
            return {
              value: s,
              label: label(s),
              description: dependents.length
                ? m.settings_features_also_turns_off_short({ list: list(dependents) })
                : undefined,
            };
          })
      : [],
  );

  function ask(slug: string, enable: boolean) {
    if (!canToggle) return;
    const needed = enable
      ? [slug, ...getDependencies(slug).filter((d) => !enabled.has(d))].filter(isPick).length
      : 0;
    const mode =
      enable && free && needed > 0 && picksUsed + needed > pickLimit ? 'swap' : 'confirm';
    pending = { slug, enable, swapFor: '', mode, message: null };
    dialogOpen = true;
  }

  async function confirm() {
    if (!pending) return;
    busy = true;
    pending.message = null;
    try {
      const change =
        pending.mode === 'swap'
          ? await swapFeatures(ws.client, ws.businessId, pending.swapFor, pending.slug)
          : await toggleFeature(ws.client, ws.businessId, pending.slug, pending.enable);
      dialogOpen = false;
      const on = change.enabled.map(label);
      const off = change.disabled.map(label);
      toast.success(
        on.length && off.length
          ? m.settings_features_toast_both({ on: on.join(', '), off: off.join(', ') })
          : on.length
            ? m.settings_features_toast_on({ list: on.join(', ') })
            : off.length
              ? m.settings_features_toast_off({ list: off.join(', ') })
              : m.settings_features_updated(),
      );
      await ws.queryClient.invalidateQueries({ queryKey: settingsKeys.features(ws.businessId) });
      await ws.refreshContext();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      if (code === 'FEATURE_SLOTS_EXHAUSTED' && pending.enable && pending.mode !== 'swap') {
        pending.mode = 'swap';
        pending.message = m.settings_features_picks_full_choose();
      } else if (code === 'PLAN_FEATURE_REQUIRED' || code === 'FEATURE_NOT_IN_PLAN') {
        pending.mode = 'plan';
        pending.message = planMessage(pending.slug);
        await features.refetch();
      } else {
        pending.message = toPresentedError(error).message;
        if (code === 'FEATURE_ALREADY_ENABLED' || code === 'FEATURE_NOT_ENABLED') {
          await features.refetch();
        }
      }
    } finally {
      busy = false;
    }
  }

  /** Why a feature can't be switched on here: the tier that has it. */
  function planMessage(slug: string): string {
    const def = getFeatureBySlug(slug);
    const tier = def ? tierLabel(def.minimumTier) : m.settings_features_higher_plan();
    return access.isOwner
      ? m.settings_features_plan_owner({ feature: label(slug), tier })
      : m.settings_features_plan_other({ feature: label(slug), tier });
  }

  const dialogTitle = $derived.by(() => {
    if (!pending) return '';
    const name = label(pending.slug);
    if (pending.mode === 'swap') return m.settings_features_swap_title({ name });
    if (pending.mode === 'plan') return m.settings_layout_plan_title({ section: name });
    return pending.enable
      ? m.settings_features_turn_on_q({ name })
      : m.settings_features_turn_off_q({ name });
  });

  // ── Business type ─────────────────────────────────────────────────────
  type LaunchType = (typeof LAUNCH_CONFIG.launchBusinessTypes)[number];
  const typeLabel = (t: LaunchType | string) => businessTypeLabel(t);
  // RX-19: retail joins the list behind PUBLIC_LAUNCH_RETAIL.
  const typeOptions = $derived(
    offeredBusinessTypes(launchFlags())
      .filter((t) => t !== ws.type)
      .map((t) => ({ value: t, label: typeLabel(t) })),
  );
  let newType = $state('');
  let preview = $state<TypeChangePreview | null>(null);
  let previewing = $state(false);
  let typeError = $state<string | null>(null);
  let typeOpen = $state(false);
  let typed = $state('');
  let changing = $state(false);
  const typePhrase = $derived(
    newType ? m.settings_features_change_to_type({ type: typeLabel(newType) }) : '',
  );

  async function startTypeChange() {
    if (!newType) return;
    previewing = true;
    typeError = null;
    try {
      preview = await previewTypeChange(ws.client, ws.businessId, newType);
      typed = '';
      typeOpen = true;
    } catch (error) {
      typeError = toPresentedError(error).message;
    } finally {
      previewing = false;
    }
  }

  async function applyTypeChange() {
    if (typed.trim() !== typePhrase) return;
    changing = true;
    try {
      await changeBusinessType(ws.client, ws.businessId, newType);
      typeOpen = false;
      toast.success(
        m.settings_features_type_changed({ name: ws.name, type: typeLabel(newType).toLowerCase() }),
      );
      const target = `/${encodeURIComponent(newType)}/${encodeURIComponent(ws.slug)}/settings/features`;
      await ws.refreshContext();
      await goto(target, { replaceState: true });
    } catch (error) {
      typeError = toPresentedError(error).message;
      typeOpen = false;
    } finally {
      changing = false;
    }
  }

  const graceDate = $derived(
    view?.graceExpiresAt ? formatDate(view.graceExpiresAt, { timeZone: ws.timezone }) : null,
  );
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_features(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader title={m.settings_rail_features()} lead={m.settings_features_lead({ name: ws.name })} />

{#if features.isError}
  <SectionError
    what={m.settings_features_noun()}
    message={toPresentedError(features.error).message}
    onRetry={() => features.refetch()}
    retrying={features.isFetching}
  />
{:else if !view}
  <FormSkeleton rows={6} toggles />
{:else}
  {#if view.graceActive}
    <div class="mb-8">
      <Alert tone="warning" title={m.settings_features_grace_title()}>
        {m.settings_features_grace_body({ date: graceDate ?? '' })}
        {access.isOwner ? m.settings_features_grace_owner() : m.settings_features_grace_other()}
        {#snippet actions()}
          {#if access.isOwner}<Button variant="outline" size="sm" href={billingHref}
              >{m.settings_see_plans()}</Button
            >{/if}
        {/snippet}
      </Alert>
    </div>
  {/if}

  <SettingsBlock
    id="plan"
    title={m.settings_features_your_plan()}
    description={free
      ? m.settings_features_plan_desc_free({ count: pickLimit, picks: pickList() })
      : m.settings_features_plan_desc_paid()}
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Badge tone="primary">{tierLabel(view.tier)}</Badge>
      {#if free}
        <p class="text-sm text-foreground tabular-nums" data-testid="feature-slots">
          <span class="font-medium"
            >{m.settings_features_picks_used({ used: picksUsed, limit: pickLimit })}</span
          ><span class="text-muted-foreground"
            >{picksOn.length ? `: ${list(picksOn).toLowerCase()}` : ''}</span
          >
        </p>
        {#if access.isOwner}
          <a
            href={billingHref}
            class="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
            >{m.settings_features_starter_all()}</a
          >
        {/if}
      {:else}
        <p class="text-sm text-muted-foreground">{m.settings_features_no_limit()}</p>
      {/if}
    </div>
    <div class="flex flex-col gap-1">
      <p class="text-sm font-medium text-foreground">{m.settings_features_always_on()}</p>
      <p class="text-sm text-muted-foreground">{list([...core, ...included])}</p>
    </div>
    {#if !canToggle}<ReadOnlyNote text={FEATURES_OWNERS} />{/if}
  </SettingsBlock>

  <SettingsBlock id="extras" title={m.settings_features_extras()}>
    <ul class="flex flex-col divide-y border-y" data-testid="feature-list">
      {#each optional as f (f.slug)}
        {@const on = enabled.has(f.slug)}
        <li class="flex items-start justify-between gap-6 py-4" data-feature={f.slug}>
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-medium text-foreground" id="feature-{f.slug}"
                >{label(f.slug)}</span
              >
              {#if isPick(f.slug)}<Badge tone={on ? 'primary' : 'neutral'}
                  >{on ? m.settings_features_your_pick() : m.settings_features_free_pick()}</Badge
                >{/if}
            </span>
            <span class="text-sm leading-6 text-pretty text-muted-foreground">{describe(f)}</span>
          </div>
          {#if canToggle}
            <Switch
              bind:checked={() => on, (v) => ask(f.slug, v)}
              aria-labelledby="feature-{f.slug}"
              class="mt-0.5"
            />
          {:else}
            <Badge tone={on ? 'success' : 'neutral'}
              >{on ? m.settings_on() : m.settings_off()}</Badge
            >
          {/if}
        </li>
      {/each}
      {#each locked as f (f.slug)}
        <li class="flex items-start justify-between gap-6 py-4" data-feature={f.slug} data-locked>
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="flex flex-wrap items-center gap-2">
              <Icon name="lock" size={16} class="shrink-0 text-muted-foreground" />
              <span class="text-sm font-medium text-foreground">{f.label}</span>
              <Badge tone="outline">{tierLabel(f.tier)}</Badge>
            </span>
            <span class="text-sm leading-6 text-pretty text-muted-foreground"
              >{sentence(f.description)}
              {access.isOwner
                ? m.settings_features_part_of({ tier: tierLabel(f.tier) })
                : m.settings_features_part_of_ask({ tier: tierLabel(f.tier) })}</span
            >
          </div>
          {#if access.isOwner}
            <Button variant="ghost" size="sm" href={billingHref} class="shrink-0"
              >{m.settings_see_plans()}</Button
            >
          {/if}
        </li>
      {/each}
    </ul>
    {#if slotsFull && canToggle}
      <p class="text-sm text-muted-foreground">
        {m.settings_features_picks_full_hint()}
      </p>
    {/if}
  </SettingsBlock>

  {#if access.isOwner && enabled.has('ai-assistant')}
    <!-- ai16: owner controls for the assistant (assistant brief §5.11). -->
    <AssistantSettings />
  {/if}

  {#if access.typeChange}
    <SettingsBlock
      id="business-type"
      title={m.settings_general_type()}
      description={m.settings_features_type_desc()}
    >
      <p class="text-sm text-foreground">
        {m.settings_features_currently({ type: typeLabel(ws.type) })}
      </p>
      <div class="flex flex-wrap items-end gap-3">
        <Field.Root class="w-full max-w-xs">
          <Field.Label>{m.settings_features_change_to()}</Field.Label>
          <Select
            options={typeOptions}
            placeholder={m.settings_features_choose_type()}
            bind:value={newType}
          />
        </Field.Root>
        <Button variant="outline" disabled={!newType} loading={previewing} onclick={startTypeChange}
          >{m.settings_features_preview_change()}</Button
        >
      </div>
      {#if typeError}<p class="text-sm font-medium text-destructive" role="alert">
          {typeError}
        </p>{/if}
    </SettingsBlock>
  {/if}
{/if}

<ConfirmDialog
  bind:open={dialogOpen}
  title={dialogTitle}
  confirmLabel={pending?.mode === 'swap'
    ? m.settings_features_swap()
    : pending?.mode === 'plan'
      ? m.common_close()
      : pending?.enable
        ? m.settings_features_turn_on()
        : m.settings_features_turn_off()}
  tone={pending && !pending.enable ? 'destructive' : 'primary'}
  {busy}
  confirmDisabled={pending?.mode === 'swap' && !pending.swapFor}
  onConfirm={() => (pending?.mode === 'plan' ? (dialogOpen = false) : confirm())}
  onCancel={() => (pending = null)}
>
  {#if pending}
    <div class="flex flex-col gap-3 text-sm leading-6 text-foreground">
      {#if pending.mode === 'swap'}
        <p class="text-muted-foreground">
          {m.settings_features_swap_body({ count: pickLimit, picks: pickList() })}
        </p>
        {#if swapOptions.length}
          <RadioGroup
            options={swapOptions}
            bind:value={pending.swapFor}
            aria-label={m.settings_features_replace_label()}
          />
        {:else}
          <p>{m.settings_features_nothing_swap()}</p>
        {/if}
      {:else if pending.mode === 'plan'}
        <p>{pending.message}</p>
        {#if access.isOwner}<Button variant="outline" size="sm" href={billingHref}
            >{m.settings_see_plans()}</Button
          >{/if}
      {:else if pending.enable}
        {#if turnsOn.length}
          <p>
            <RichText text={m.settings_features_also_on({ list: slot('list') })}
              >{#snippet part()}<strong>{list(turnsOn)}</strong>{/snippet}</RichText
            >
          </p>
        {/if}
        {#if free && slotsNeeded > 0}
          <p class="text-muted-foreground">
            {m.settings_features_uses_picks({
              count: slotsNeeded,
              after: picksUsed + slotsNeeded,
              limit: pickLimit,
            })}
          </p>
        {/if}
        {#if !turnsOn.length && !(free && slotsNeeded > 0)}
          <p class="text-muted-foreground">{m.settings_features_appears()}</p>
        {/if}
      {:else}
        {#if turnsOff.length}
          <p>
            <RichText text={m.settings_features_also_off({ list: slot('list') })}
              >{#snippet part()}<strong>{list(turnsOff)}</strong>{/snippet}</RichText
            >
          </p>
        {/if}
        <p class="text-muted-foreground">
          {m.settings_features_leaves_menu()}
        </p>
      {/if}
      {#if pending.message && pending.mode !== 'plan'}
        <p class="font-medium text-destructive" role="alert">{pending.message}</p>
      {/if}
    </div>
  {/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={typeOpen}
  title={typePhrase ? `${typePhrase}?` : m.settings_features_change_type_q()}
  confirmLabel={typePhrase || m.settings_features_change()}
  tone="destructive"
  busy={changing}
  confirmDisabled={typed.trim() !== typePhrase}
  onConfirm={applyTypeChange}
>
  {#if preview}
    <div class="flex flex-col gap-3 text-sm leading-6">
      {#if preview.willBeDisabled.length}
        <p>
          <RichText text={m.settings_features_turns_off_list({ list: slot('list') })}
            >{#snippet part()}<strong
                >{preview!.willBeDisabled.map((f) => label(f.slug)).join(', ')}</strong
              >{/snippet}</RichText
          >
        </p>
      {/if}
      {#if preview.willBeAdded.length}
        <p>
          <RichText text={m.settings_features_turns_on_list({ list: slot('list') })}
            >{#snippet part()}<strong
                >{preview!.willBeAdded.map((f) => label(f.slug)).join(', ')}</strong
              >{/snippet}</RichText
          >
        </p>
      {/if}
      {#if !preview.willBeDisabled.length && !preview.willBeAdded.length}
        <p class="text-muted-foreground">{m.settings_features_no_change()}</p>
      {/if}
      <p class="text-muted-foreground">
        {m.settings_features_type_picks({ count: preview.newSlotLimit })}
      </p>
      <Field.Root>
        <Field.Label>{m.settings_features_type_confirm({ phrase: typePhrase })}</Field.Label>
        <Input bind:value={typed} autocomplete="off" />
      </Field.Root>
    </div>
  {/if}
</ConfirmDialog>
