<script lang="ts">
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
    TIER_LABELS as TIER,
    featureGranted,
    getBusinessTypeConfig,
    getDependencies,
    getDependents,
    getFeatureBySlug,
    getFeatureLabel,
    getFeatureTypeConfig,
  } from '@ocopus/domain/browser';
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
  import { PICK_SLUGS, pickList } from '$lib/billing/plan-features';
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
  const label = (slug: string) => getFeatureLabel(slug, ws.type);
  const list = (slugs: readonly string[]) => slugs.map(label).join(', ');

  const view = $derived(features.data ?? null);
  const enabled = $derived(new Set(view?.enabledFeatures ?? []));
  const core = $derived((view?.coreFeatures ?? []).filter((s) => !HIDDEN.has(s)));
  const optional = $derived((view?.available ?? []).filter((f) => !f.isCore && !HIDDEN.has(f.slug)));
  // Plan-only features (full analytics) have no switch: the plan grants them.
  const planOnly = FEATURE_REGISTRY.filter((f) => f.planOnly && !HIDDEN.has(f.slug));
  const included = $derived(
    view ? planOnly.filter((f) => featureGranted(view.tier, f.slug)).map((f) => f.slug) : [],
  );
  const locked = $derived.by(() => {
    if (!view) return [];
    const offered = new Set(view.available.map((f) => f.slug));
    return [
      ...getFeatureTypeConfig(ws.type).availableFeatures.filter(
        (s) => !offered.has(s) && !HIDDEN.has(s) && !core.includes(s),
      ),
      ...planOnly.map((f) => f.slug).filter((s) => !included.includes(s)),
    ]
      .flatMap((s) => {
        const f = getFeatureBySlug(s);
        return f ? [{ slug: s, label: label(s), description: f.description, tier: f.minimumTier }] : [];
      })
      .sort((a, b) => FEATURE_TIERS.indexOf(a.tier) - FEATURE_TIERS.indexOf(b.tier));
  });
  const free = $derived(view?.tier === 'FREE');
  /** On Free only the picks count (plans v2); paid plans have no limit. */
  const isPick = (slug: string) => free && FREE_PICK_SLUGS.includes(slug);
  const picksOn = $derived(PICK_SLUGS.filter((s) => enabled.has(s)));
  const pickLimit = $derived(view?.extraSlots && view.extraSlots < 999 ? view.extraSlots : FREE_PICK_LIMIT);
  const picksUsed = $derived(view?.extraSlotsUsed ?? picksOn.length);
  const slotsFull = $derived(!!view && free && picksUsed >= pickLimit);
  const billingHref = $derived(`${ws.base}/billing`);

  const sentence = (d: string) => (d.trim() && !/[.!?]$/.test(d.trim()) ? `${d.trim()}.` : d.trim());

  function describe(f: { description: string; dependsOn: readonly string[] }) {
    const d = f.description.trim();
    const bits = [d && !/[.!?]$/.test(d) ? `${d}.` : d];
    const deps = f.dependsOn.filter((d) => !HIDDEN.has(d));
    if (deps.length) bits.push(`Needs ${list(deps)}.`);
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
          .filter((s) => isPick(s) && s !== pending!.slug && !getDependencies(pending!.slug).includes(s))
          .map((s) => {
            const dependents = getDependents(s).filter((d) => enabled.has(d));
            return {
              value: s,
              label: label(s),
              description: dependents.length ? `Also turns off ${list(dependents)}` : undefined,
            };
          })
      : [],
  );

  function ask(slug: string, enable: boolean) {
    if (!canToggle) return;
    const needed = enable ? [slug, ...getDependencies(slug).filter((d) => !enabled.has(d))].filter(isPick).length : 0;
    const mode = enable && free && needed > 0 && picksUsed + needed > pickLimit ? 'swap' : 'confirm';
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
        [on.length ? `Turned on ${on.join(', ')}` : '', off.length ? `turned off ${off.join(', ')}` : '']
          .filter(Boolean)
          .join('; ')
          .replace(/^t/, 'T') || 'Features updated',
      );
      await ws.queryClient.invalidateQueries({ queryKey: settingsKeys.features(ws.businessId) });
      await ws.refreshContext();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      if (code === 'FEATURE_SLOTS_EXHAUSTED' && pending.enable && pending.mode !== 'swap') {
        pending.mode = 'swap';
        pending.message = `Both Free picks are in use. Choose one to replace.`;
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
    const tierName = def ? TIER[def.minimumTier] : 'a higher plan';
    return access.isOwner
      ? `${label(slug)} is part of ${tierName} and above. Compare the plans to add it.`
      : `${label(slug)} is part of ${tierName} and above. Ask the owner to upgrade.`;
  }

  const dialogTitle = $derived.by(() => {
    if (!pending) return '';
    const name = label(pending.slug);
    if (pending.mode === 'swap') return `Swap a feature for ${name}`;
    if (pending.mode === 'plan') return `${name} isn't on your plan`;
    return pending.enable ? `Turn on ${name}?` : `Turn off ${name}?`;
  });

  // ── Business type ─────────────────────────────────────────────────────
  type LaunchType = (typeof LAUNCH_CONFIG.launchBusinessTypes)[number];
  const typeLabel = (t: string) =>
    getBusinessTypeConfig(t as LaunchType)?.label ?? t.replace(/_/g, ' ');
  const typeOptions = $derived(
    LAUNCH_CONFIG.launchBusinessTypes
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
  const typePhrase = $derived(newType ? `Change to ${typeLabel(newType)}` : '');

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
      toast.success(`${ws.name} is now a ${typeLabel(newType).toLowerCase()}`);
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

<svelte:head><title>Features · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader title="Features" lead="Turn on what {ws.name} runs. The app's menu follows straight away." />

{#if features.isError}
  <SectionError
    what="features"
    message={toPresentedError(features.error).message}
    onRetry={() => features.refetch()}
    retrying={features.isFetching}
  />
{:else if !view}
  <FormSkeleton rows={6} toggles />
{:else}
  {#if view.graceActive}
    <div class="mb-8">
      <Alert tone="warning" title="Some features are read-only">
        Features your plan no longer includes are read-only until {graceDate}, then they turn off.
        {access.isOwner ? 'Choose a plan to keep them.' : 'Ask the owner to choose a plan to keep them.'}
        {#snippet actions()}
          {#if access.isOwner}<Button variant="outline" size="sm" href={billingHref}>See plans</Button>{/if}
        {/snippet}
      </Alert>
    </div>
  {/if}

  <SettingsBlock
    id="plan"
    title="Your plan"
    description={free
      ? `Core features are always on. Free includes ${pickLimit} of ${pickList(ws.type)}: your picks.`
      : 'Core features are always on, and every extra on your plan has no limit.'}
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Badge tone="primary">{TIER[view.tier]}</Badge>
      {#if free}
        <p class="text-sm text-foreground tabular-nums" data-testid="feature-slots">
          <span class="font-medium">{picksUsed} of {pickLimit} picks used</span><span
            class="text-muted-foreground"
            >{picksOn.length ? `: ${list(picksOn).toLowerCase()}` : ''}</span
          >
        </p>
        {#if access.isOwner}
          <a
            href={billingHref}
            class="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
            >Starter has all three</a
          >
        {/if}
      {:else}
        <p class="text-sm text-muted-foreground">No limit on extras.</p>
      {/if}
    </div>
    <div class="flex flex-col gap-1">
      <p class="text-sm font-medium text-foreground">Always on</p>
      <p class="text-sm text-muted-foreground">{list([...core, ...included])}</p>
    </div>
    {#if !canToggle}<ReadOnlyNote text={FEATURES_OWNERS} />{/if}
  </SettingsBlock>

  <SettingsBlock id="extras" title="Extras">
    <ul class="flex flex-col divide-y border-y" data-testid="feature-list">
      {#each optional as f (f.slug)}
        {@const on = enabled.has(f.slug)}
        <li class="flex items-start justify-between gap-6 py-4" data-feature={f.slug}>
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-medium text-foreground" id="feature-{f.slug}">{label(f.slug)}</span>
              {#if isPick(f.slug)}<Badge tone={on ? 'primary' : 'neutral'}>{on ? 'Your pick' : 'Free pick'}</Badge>{/if}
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
            <Badge tone={on ? 'success' : 'neutral'}>{on ? 'On' : 'Off'}</Badge>
          {/if}
        </li>
      {/each}
      {#each locked as f (f.slug)}
        <li class="flex items-start justify-between gap-6 py-4" data-feature={f.slug} data-locked>
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="flex flex-wrap items-center gap-2">
              <Icon name="lock" size={16} class="shrink-0 text-muted-foreground" />
              <span class="text-sm font-medium text-foreground">{f.label}</span>
              <Badge tone="outline">{TIER[f.tier]}</Badge>
            </span>
            <span class="text-sm leading-6 text-pretty text-muted-foreground"
              >{sentence(f.description)} {access.isOwner
                ? `Part of ${TIER[f.tier]} and above.`
                : `Part of ${TIER[f.tier]} and above. Ask the owner to upgrade.`}</span
            >
          </div>
          {#if access.isOwner}
            <Button variant="ghost" size="sm" href={billingHref} class="shrink-0"
              >See plans</Button
            >
          {/if}
        </li>
      {/each}
    </ul>
    {#if slotsFull && canToggle}
      <p class="text-sm text-muted-foreground">
        Both Free picks are in use. Turning on the third lets you swap it for one you have.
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
      title="Business type"
      description="Decides which features are offered. Features the new type doesn't offer are turned off."
    >
      <p class="text-sm text-foreground">Currently: {typeLabel(ws.type)}</p>
      <div class="flex flex-wrap items-end gap-3">
        <Field.Root class="w-full max-w-xs">
          <Field.Label>Change to</Field.Label>
          <Select options={typeOptions} placeholder="Choose a type" bind:value={newType} />
        </Field.Root>
        <Button variant="outline" disabled={!newType} loading={previewing} onclick={startTypeChange}
          >Preview the change</Button
        >
      </div>
      {#if typeError}<p class="text-sm font-medium text-destructive" role="alert">{typeError}</p>{/if}
    </SettingsBlock>
  {/if}
{/if}

<ConfirmDialog
  bind:open={dialogOpen}
  title={dialogTitle}
  confirmLabel={pending?.mode === 'swap'
    ? 'Swap'
    : pending?.mode === 'plan'
      ? 'Close'
      : pending?.enable
        ? 'Turn on'
        : 'Turn off'}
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
          Free includes {pickLimit} of {pickList(ws.type)}, and both picks are in use. Choose one to turn
          off; both changes happen together. Starter has all three.
        </p>
        {#if swapOptions.length}
          <RadioGroup
            options={swapOptions}
            bind:value={pending.swapFor}
            aria-label="Feature to replace"
          />
        {:else}
          <p>Nothing can be swapped out for this one.</p>
        {/if}
      {:else if pending.mode === 'plan'}
        <p>{pending.message}</p>
        {#if access.isOwner}<Button variant="outline" size="sm" href={billingHref}>See plans</Button>{/if}
      {:else if pending.enable}
        {#if turnsOn.length}
          <p>This also turns on <strong>{list(turnsOn)}</strong>.</p>
        {/if}
        {#if free && slotsNeeded > 0}
          <p class="text-muted-foreground">
            Uses {slotsNeeded === 1 ? 'one' : slotsNeeded} of your Free picks ({picksUsed + slotsNeeded} of
            {pickLimit}).
          </p>
        {/if}
        {#if !turnsOn.length && !(free && slotsNeeded > 0)}
          <p class="text-muted-foreground">It appears in the menu for everyone who can use it.</p>
        {/if}
      {:else}
        {#if turnsOff.length}
          <p>This also turns off <strong>{list(turnsOff)}</strong>, which need it.</p>
        {/if}
        <p class="text-muted-foreground">
          Its pages leave the menu. Nothing is deleted; turning it back on brings it all back.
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
  title={typePhrase ? `${typePhrase}?` : 'Change business type?'}
  confirmLabel={typePhrase || 'Change'}
  tone="destructive"
  busy={changing}
  confirmDisabled={typed.trim() !== typePhrase}
  onConfirm={applyTypeChange}
>
  {#if preview}
    <div class="flex flex-col gap-3 text-sm leading-6">
      {#if preview.willBeDisabled.length}
        <p>Turns off: <strong>{preview.willBeDisabled.map((f) => label(f.slug)).join(', ')}</strong></p>
      {/if}
      {#if preview.willBeAdded.length}
        <p>Turns on: <strong>{preview.willBeAdded.map((f) => label(f.slug)).join(', ')}</strong></p>
      {/if}
      {#if !preview.willBeDisabled.length && !preview.willBeAdded.length}
        <p class="text-muted-foreground">No features change.</p>
      {/if}
      <p class="text-muted-foreground">Free picks for this type: {preview.newSlotLimit}.</p>
      <Field.Root>
        <Field.Label>Type “{typePhrase}” to confirm</Field.Label>
        <Input bind:value={typed} autocomplete="off" />
      </Field.Root>
    </div>
  {/if}
</ConfirmDialog>
