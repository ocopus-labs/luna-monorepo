<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { verticalOf, type OnboardingStepId } from '@ocopus/domain/browser';
  import {
    STORAGE_KEYS,
    browserStorage,
    patchOnboarding,
    readStored,
    removeStored,
    takePlanIntent,
    takeSignupSource,
    toPresentedError,
    type BusinessRecord,
    type OnboardingStatus,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Progress, Sheet, Stepper } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient, signOutEverywhere } from '$lib/session/staff';
  import Brand from '$lib/shell/Brand.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import CatalogStep from './steps/CatalogStep.svelte';
  import EssentialsStep from './steps/EssentialsStep.svelte';
  import FeaturesStep from './steps/FeaturesStep.svelte';
  import LaunchStep from './steps/LaunchStep.svelte';
  import PaymentStep from './steps/PaymentStep.svelte';
  import TablesStep from './steps/TablesStep.svelte';
  import { Wizard } from './wizard.svelte';
  import type { SetupCapabilities, SetupMode } from './types';
  import { m } from '@ocopus/i18n/messages';
  import { stepLabel, stepProgressLabel } from './labels';

  interface Props {
    user: { id: string; name: string; email: string };
    business: BusinessRecord | null;
    onboarding: OnboardingStatus | null;
    can: SetupCapabilities | null;
    mode: SetupMode;
    /** A pending account deletion, which creating a business cancels (AUTH-FR-36). */
    deletionPending?: boolean;
  }

  let { user, business, onboarding, can, mode, deletionPending = false }: Props = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const queryClient = useQueryClient();
  // Remounted per business (keyed in the page), so the initial props are the state.
  // svelte-ignore state_referenced_locally
  const wizard = new Wizard({
    business,
    state: onboarding?.state ?? {},
    catalog: onboarding?.catalog ?? null,
    kind: mode.kind === 'franchise' ? mode.businessKind : undefined,
  });

  // The plan picked on pricing (AUTH-FR-10, MKT-BE-1): shown on the launch
  // step, consumed once by Launch. Null on the server and for franchise locations.
  // svelte-ignore state_referenced_locally
  const planIntent =
    mode.kind === 'franchise'
      ? null
      : readStored<string>(browserStorage(), STORAGE_KEYS.planIntent);

  let busy = $state(false);
  let launching = $state(false);
  let launchError = $state<string | null>(null);
  let stepsOpen = $state(false);
  let signingOut = $state(false);
  let heading = $state<HTMLHeadingElement | null>(null);
  let scroller = $state<HTMLDivElement | null>(null);
  let announcement = $state('');
  let active = $state<{ submit: () => Promise<void> } | null>(null);

  const franchise = $derived(mode.kind === 'franchise' ? mode.franchise : null);
  // RX-38: back to the brand's HQ (a draft brand's HQ opens its create wizard).
  const cancelHref = $derived(
    franchise ? `/franchise/${encodeURIComponent(franchise.slug)}` : '/dashboard',
  );
  const index = $derived(wizard.visible.indexOf(wizard.current));
  // The domain's English step labels, in the UI language.
  // QA ONB-2: the catalog step and its copy are named by the business's vertical.
  // CQ-13 (V-28): before the business exists, the type being chosen names it.
  const vertical = $derived(verticalOf(wizard.business?.type ?? wizard.draftType));
  const steps = $derived(
    wizard.steps.map((s) => ({ ...s, label: stepLabel(s.id, vertical, wizard.warehouse) })),
  );
  const progressLabel = $derived(stepProgressLabel(wizard.progress));
  const currentLabel = $derived(steps.find((s) => s.id === wizard.current)?.label ?? '');
  const canSkip = $derived(wizard.current === 'catalog' || wizard.current === 'tables');

  // ML-3: a warehouse's essentials and tax step say what it is and why GST matters there.
  const warehouseCopy = (store: () => string, warehouse: () => string) => () =>
    wizard.warehouse ? warehouse() : store();
  const COPY: Record<OnboardingStepId, { title: () => string; lead: () => string }> = {
    essentials: {
      title: m.onboarding_essentials_title,
      lead: warehouseCopy(m.onboarding_essentials_lead, m.onboarding_wh_essentials_lead),
    },
    features: { title: m.onboarding_features_title, lead: m.onboarding_features_lead },
    catalog: {
      title: () => m.onboarding_catalog_title({ vertical }),
      lead: () => m.onboarding_catalog_lead({ vertical }),
    },
    tables: { title: m.onboarding_tables_title, lead: m.onboarding_tables_lead },
    payment: {
      title: warehouseCopy(m.onboarding_payment_title, m.onboarding_wh_tax_title),
      lead: warehouseCopy(m.onboarding_payment_lead, m.onboarding_wh_tax_lead),
    },
    launch: { title: m.onboarding_launch_title, lead: m.onboarding_launch_lead },
  };

  // Focus the step heading and announce the step on every change (ONB-FR-03).
  let lastStep = wizard.current;
  $effect(() => {
    const step = wizard.current;
    if (step === lastStep) return;
    lastStep = step;
    announcement = m.onboarding_step_announce({
      n: index + 1,
      total: wizard.visible.length,
      label: currentLabel,
    });
    heading?.focus();
    window.scrollTo({ top: 0 });
    scroller?.scrollTo({ top: 0 });
  });

  async function onCreated(created: BusinessRecord) {
    // MKT-WEB-3: the sign-up source is kept until the first business exists.
    // Storing it on the business (`signupSource`) needs an API field; until
    // then it is only cleared here.
    if (mode.kind !== 'franchise') takeSignupSource(browserStorage());
    // The API seeds the onboarding state on create (at the features step).
    // Reload through the server so capabilities are computed for the new role.
    await goto(`/business/setup?resume=${encodeURIComponent(created.id)}`, {
      replaceState: true,
      invalidateAll: true,
    });
  }

  async function primary() {
    if (wizard.current === 'launch') return launch();
    if (busy || !active) return;
    await active.submit();
  }

  async function launch() {
    if (!wizard.business) return;
    launching = true;
    launchError = null;
    try {
      // ONB-FR-28: launch only after the server records completion.
      await patchOnboarding(browserStaffClient(), wizard.business.id, { complete: true });
      removeStored(browserStorage(), STORAGE_KEYS.onboardingDraft, user.id);
      takePlanIntent(browserStorage());
      const b = wizard.business;
      await goto(
        franchise
          ? `/franchise/${encodeURIComponent(franchise.slug)}`
          : `${tenantBase(b.type, b.slug)}/pos/new-order`,
        { invalidateAll: true },
      );
    } catch (error) {
      launchError = toPresentedError(error).message;
      launching = false;
    }
  }

  async function signOut() {
    signingOut = true;
    await signOutEverywhere(queryClient).catch(() => (signingOut = false));
  }

  const primaryLabel = $derived.by(() => {
    if (wizard.current === 'launch')
      return launching ? m.onboarding_launching() : m.onboarding_launch_business();
    if (wizard.current === 'essentials' && !wizard.business)
      return busy ? m.onboarding_creating() : m.onboarding_create_business();
    return busy ? m.common_saving() : m.onboarding_save_continue();
  });
</script>

<div class="min-h-dvh bg-canvas sm:p-3 lg:flex lg:items-start lg:gap-3">
  <!-- Step rail (R13), its own plane on the canvas (R12) -->
  <aside
    class="hidden w-72 shrink-0 flex-col gap-6 rounded-[1.25rem] bg-sidebar p-4 lg:sticky lg:top-3 lg:flex lg:h-[calc(100dvh-1.5rem)]"
  >
    <a
      href="/dashboard"
      class="-m-1 self-start rounded-lg p-1 px-2"
      aria-label={m.onboarding_all_businesses({ app: appName })}
    >
      <Brand name={appName} />
    </a>
    <div class="flex flex-col gap-3 rounded-2xl bg-accent-panel p-4 text-accent-panel-foreground">
      <p class="text-xs font-medium text-accent-panel-foreground/75">
        {#if !franchise}{m.onboarding_business_setup()}{:else if wizard.warehouse}{m.onboarding_new_warehouse(
            { name: franchise.name },
          )}{:else}{m.onboarding_new_location({ name: franchise.name })}{/if}
      </p>
      <!-- CQ-13 (A-22): no step total until the type decides the steps. -->
      {#if wizard.stepsKnown}
        <p class="flex items-baseline gap-1.5 tabular-nums">
          <span class="text-[2.5rem] leading-none font-semibold tracking-[-0.04em]"
            >{wizard.progress.done}</span
          >
          <span class="text-base text-accent-panel-foreground/70"
            >{m.onboarding_steps_done_suffix({ total: wizard.progress.total })}</span
          >
        </p>
        <Progress
          inverse
          hatched
          value={wizard.progress.done}
          max={wizard.progress.total}
          label={m.onboarding_setup_progress()}
          valueText={progressLabel}
        />
      {/if}
    </div>
    <Stepper
      class="-mx-1 min-h-0 flex-1 overflow-y-auto"
      label={m.onboarding_setup_steps()}
      {steps}
      onSelect={wizard.business ? (id) => wizard.go(id as OnboardingStepId) : undefined}
    />
    <div class="flex items-center gap-2 border-t pt-3">
      <span class="min-w-0 flex-1 truncate px-2 text-xs text-muted-foreground">{user.email}</span>
      <Button variant="ghost" size="sm" loading={signingOut} onclick={signOut}>
        <Icon name="logout" size={16} />
        {m.onboarding_sign_out()}
      </Button>
    </div>
  </aside>

  <div
    class="flex min-h-dvh min-w-0 flex-1 flex-col bg-background sm:min-h-[calc(100dvh-1.5rem)] sm:rounded-[1.25rem] sm:shadow-xs lg:sticky lg:top-3 lg:h-[calc(100dvh-1.5rem)] lg:min-h-0"
  >
    <!-- Compact header and step bar below lg -->
    <header class="flex flex-col gap-4 border-b px-4 py-3 sm:px-6 lg:hidden">
      <div class="flex items-center gap-3">
        <a
          href="/dashboard"
          class="-m-1 rounded-lg p-1"
          aria-label={m.onboarding_all_businesses({ app: appName })}
        >
          <Brand name={appName} />
        </a>
        <div class="ml-auto">
          <Button variant="ghost" size="sm" loading={signingOut} onclick={signOut}>
            <Icon name="logout" size={16} />
            {m.onboarding_sign_out()}
          </Button>
        </div>
      </div>
      <div class="flex items-center gap-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <p class="truncate text-sm text-foreground">
            <span class="font-medium tabular-nums"
              >{wizard.stepsKnown
                ? m.onboarding_step_n_of({ n: index + 1, total: wizard.visible.length })
                : m.onboarding_step_n({ n: index + 1 })}</span
            >
            <span class="text-muted-foreground"> · {currentLabel}</span>
          </p>
          {#if wizard.stepsKnown}
            <Progress
              hatched
              value={wizard.progress.done}
              max={wizard.progress.total}
              label={m.onboarding_setup_progress()}
              valueText={progressLabel}
            />
          {/if}
        </div>
        <Button variant="outline" size="sm" onclick={() => (stepsOpen = true)}>
          <Icon name="steps" size={16} />
          {m.onboarding_steps_button()}
        </Button>
      </div>
    </header>

    <!-- The step scrolls inside the frame from lg up; the footer sits below it, never over a row. -->
    <div bind:this={scroller} class="relative flex min-h-0 flex-1 flex-col lg:overflow-y-auto">
      <div
        class="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col px-4 pt-8 pb-10 sm:px-8 lg:px-12 lg:pt-14"
      >
        {#if deletionPending && !wizard.business}
          <!-- PRD 01 AUTH-FR-36 (Q69): creating a business cancels a pending deletion. -->
          <Alert tone="info" title={m.onboarding_deletion_title()} class="mb-6">
            {m.onboarding_deletion_body()}
          </Alert>
        {/if}
        {#if wizard.syncError}
          <Alert tone="warning" title={m.onboarding_sync_title()}>
            {m.onboarding_sync_body({ reason: wizard.syncError })}
            {#snippet actions()}
              <Button
                size="sm"
                variant="outline"
                loading={wizard.syncing}
                onclick={() => wizard.retrySync()}>{m.onboarding_retry_now()}</Button
              >
            {/snippet}
          </Alert>
        {/if}

        <section class="flex flex-1 flex-col" aria-labelledby="step-title">
          <div class="flex flex-col gap-2 pb-10">
            <h1
              id="step-title"
              bind:this={heading}
              tabindex="-1"
              class="text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-balance text-foreground outline-none sm:text-[2rem]"
            >
              {COPY[wizard.current].title()}
            </h1>
            <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">
              {COPY[wizard.current].lead()}
            </p>
          </div>

          <div>
            {#key wizard.current}
              <div class="motion-safe:animate-step-in">
                {#if wizard.current === 'essentials'}
                  <EssentialsStep
                    bind:this={active}
                    bind:busy
                    {wizard}
                    userId={user.id}
                    userEmail={user.email}
                    franchiseId={franchise?.id ?? null}
                    canEdit={can?.editEssentials ?? true}
                    canEditLogo={can?.editLogo ?? true}
                    {onCreated}
                  />
                {:else if wizard.current === 'features'}
                  <FeaturesStep
                    bind:this={active}
                    bind:busy
                    {wizard}
                    canToggle={can?.toggleFeatures ?? false}
                  />
                {:else if wizard.current === 'catalog'}
                  <CatalogStep
                    bind:this={active}
                    bind:busy
                    {wizard}
                    canWrite={can?.seedCatalog ?? false}
                  />
                {:else if wizard.current === 'tables'}
                  <TablesStep
                    bind:this={active}
                    bind:busy
                    {wizard}
                    canWrite={can?.createTables ?? false}
                  />
                {:else if wizard.current === 'payment'}
                  <PaymentStep
                    bind:this={active}
                    bind:busy
                    {wizard}
                    can={{
                      savePaymentMethods: can?.savePaymentMethods ?? false,
                      saveUpi: can?.saveUpi ?? false,
                      saveTax: can?.saveTax ?? false,
                    }}
                  />
                {:else}
                  <LaunchStep
                    {wizard}
                    {launchError}
                    {planIntent}
                    canReadCredentials={can?.readCredentials ?? false}
                    canSaveHours={can?.saveHours ?? false}
                    canChoosePalette={can?.editEssentials ?? false}
                    onGoTo={(id) => wizard.go(id)}
                  />
                {/if}
              </div>
            {/key}
          </div>
        </section>
      </div>
    </div>
    <div
      class="sticky bottom-0 z-10 border-t bg-background px-4 py-4 sm:rounded-b-[1.25rem] sm:px-8 lg:static lg:px-12"
    >
      <div class="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-3">
        {#if wizard.previous && wizard.business}
          <Button
            variant="ghost"
            disabled={busy || launching}
            onclick={() => wizard.go(wizard.previous!)}
          >
            <Icon name="arrow-left" />
            {m.common_back()}
          </Button>
        {:else if !wizard.business}
          <Button variant="ghost" href={cancelHref}>{m.common_cancel()}</Button>
        {/if}
        <div class="ml-auto flex items-center gap-2">
          {#if canSkip}
            <Button variant="ghost" disabled={busy} onclick={() => wizard.skip()}
              >{m.onboarding_skip()}</Button
            >
          {/if}
          <Button loading={busy || launching} onclick={primary}>
            {primaryLabel}
            {#if !busy && !launching && wizard.current !== 'launch'}<Icon name="arrow-right" />{/if}
          </Button>
        </div>
      </div>
    </div>
  </div>
</div>

<p class="sr-only" aria-live="polite">{announcement}</p>

<Sheet.Root bind:open={stepsOpen}>
  <Sheet.Content side="bottom" class="px-4 pt-6 pb-6">
    <Sheet.Header class="px-2.5">
      <Sheet.Title>{m.onboarding_setup_steps()}</Sheet.Title>
      {#if wizard.stepsKnown}<Sheet.Description>{progressLabel}</Sheet.Description>{/if}
    </Sheet.Header>
    <Stepper
      class="mt-4"
      label={m.onboarding_setup_steps()}
      {steps}
      onSelect={wizard.business
        ? (id) => {
            stepsOpen = false;
            void wizard.go(id as OnboardingStepId);
          }
        : undefined}
    />
  </Sheet.Content>
</Sheet.Root>
