<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import LogOut from '@lucide/svelte/icons/log-out';
  import type { OnboardingStepId } from '@ocopus/domain';
  import {
    STORAGE_KEYS,
    browserStorage,
    patchOnboarding,
    removeStored,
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
  import { businessTypeLabel } from './essentials';
  import CatalogStep from './steps/CatalogStep.svelte';
  import EssentialsStep from './steps/EssentialsStep.svelte';
  import FeaturesStep from './steps/FeaturesStep.svelte';
  import LaunchStep from './steps/LaunchStep.svelte';
  import PaymentStep from './steps/PaymentStep.svelte';
  import TablesStep from './steps/TablesStep.svelte';
  import { Wizard } from './wizard.svelte';
  import type { SetupCapabilities, SetupMode } from './types';

  interface Props {
    user: { id: string; name: string; email: string };
    business: BusinessRecord | null;
    onboarding: OnboardingStatus | null;
    can: SetupCapabilities | null;
    mode: SetupMode;
    onLimit: (message: string) => void;
  }

  let { user, business, onboarding, can, mode, onLimit }: Props = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const queryClient = useQueryClient();
  // Remounted per business (keyed in the page), so the initial props are the state.
  // svelte-ignore state_referenced_locally
  const wizard = new Wizard({ business, state: onboarding?.state ?? {} });

  let busy = $state(false);
  let launching = $state(false);
  let launchError = $state<string | null>(null);
  let stepsOpen = $state(false);
  let signingOut = $state(false);
  let heading = $state<HTMLHeadingElement | null>(null);
  let announcement = $state('');
  let active = $state<{ submit: () => Promise<void> } | null>(null);

  const franchise = $derived(mode.kind === 'franchise' ? mode.franchise : null);
  const cancelHref = $derived(franchise ? `/franchise/${franchise.slug}/locations` : '/dashboard');
  const index = $derived(wizard.visible.indexOf(wizard.current));
  const currentLabel = $derived(wizard.steps.find((s) => s.id === wizard.current)?.label ?? '');
  const canSkip = $derived(wizard.current === 'catalog' || wizard.current === 'tables');

  const COPY: Record<OnboardingStepId, { title: string; lead: string }> = {
    essentials: {
      title: 'Tell us about your business',
      lead: 'The basics that appear on bills and receipts. You can change everything except the type later.',
    },
    features: {
      title: 'Choose what you’ll use',
      lead: 'Turn on what fits how you work. Each one adds its own screens; nothing else changes.',
    },
    catalog: {
      title: 'Add your menu',
      lead: 'Start with a few items so you can take an order today. You can fill in the rest later.',
    },
    tables: {
      title: 'Set up your tables',
      lead: 'Create the tables you serve at. Names and seats can be changed on the floor plan.',
    },
    payment: {
      title: 'Payments and GST',
      lead: 'How customers pay you and how GST appears on bills.',
    },
    launch: {
      title: 'Review and launch',
      lead: 'Here’s what’s ready. Anything left can be done after launch.',
    },
  };

  // Focus the step heading and announce the step on every change (ONB-FR-03).
  let lastStep = wizard.current;
  $effect(() => {
    const step = wizard.current;
    if (step === lastStep) return;
    lastStep = step;
    announcement = `Step ${index + 1} of ${wizard.visible.length}: ${currentLabel}`;
    heading?.focus();
    window.scrollTo({ top: 0 });
  });

  async function onCreated(created: BusinessRecord) {
    const city = created.address.city;
    // The API doesn't initialise onboarding state on create; seed it here.
    await patchOnboarding(browserStaffClient(), created.id, {
      currentStepId: 'features',
      furthestStepId: 'features',
      selectedFeatures: [...created.enabledFeatures],
      summaries: { essentials: `${businessTypeLabel(created.type)}${city ? ` in ${city}` : ''}` },
    }).catch(() => undefined);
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
      const b = wizard.business;
      await goto(
        franchise
          ? `/franchise/${encodeURIComponent(franchise.slug)}/locations`
          : `${tenantBase(b.type, b.slug)}/pos/new-order?tour=true`,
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
    if (wizard.current === 'launch') return launching ? 'Launching…' : 'Launch business';
    if (wizard.current === 'essentials' && !wizard.business)
      return busy ? 'Creating…' : 'Create business';
    return busy ? 'Saving…' : 'Save and continue';
  });
</script>

<div class="min-h-dvh bg-background">
  <header class="sticky top-0 z-30 border-b bg-background/95 backdrop-blur-sm">
    <div class="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
      <a
        href="/dashboard"
        class="-m-1 shrink-0 rounded-lg p-1"
        aria-label="{appName}, all businesses"
      >
        <Brand name={appName} />
      </a>
      <span class="hidden h-5 w-px bg-border sm:block" aria-hidden="true"></span>
      <p class="hidden min-w-0 truncate text-sm text-muted-foreground sm:block">
        {franchise ? `New location for ${franchise.name}` : 'Business setup'}
      </p>
      <div class="ml-auto flex items-center gap-2">
        <span class="hidden max-w-48 truncate text-sm text-muted-foreground md:block"
          >{user.email}</span
        >
        <Button variant="ghost" size="sm" loading={signingOut} onclick={signOut}>
          <LogOut /> Sign out
        </Button>
      </div>
    </div>
  </header>

  <div
    class="mx-auto grid max-w-6xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10 lg:py-10"
  >
    <!-- Step nav (R13): desktop rail -->
    <aside class="hidden lg:block">
      <div class="sticky top-26 flex flex-col gap-5">
        <div class="flex flex-col gap-2 px-2.5">
          <p class="text-sm font-medium text-foreground tabular-nums">{wizard.progress.label}</p>
          <Progress
            value={wizard.progress.done}
            max={wizard.progress.total}
            label="Setup progress"
            valueText={wizard.progress.label}
          />
        </div>
        <Stepper
          label="Setup steps"
          steps={wizard.steps}
          onSelect={wizard.business ? (id) => wizard.go(id as OnboardingStepId) : undefined}
        />
      </div>
    </aside>

    <!-- Step nav: compact bar below lg -->
    <div class="flex items-center gap-3 rounded-xl border bg-card px-4 py-3 lg:hidden">
      <div class="flex min-w-0 flex-1 flex-col gap-1.5">
        <p class="truncate text-sm text-foreground">
          <span class="font-medium tabular-nums">Step {index + 1} of {wizard.visible.length}</span>
          <span class="text-muted-foreground"> · {currentLabel}</span>
        </p>
        <Progress
          value={wizard.progress.done}
          max={wizard.progress.total}
          label="Setup progress"
          valueText={wizard.progress.label}
        />
      </div>
      <Button variant="outline" size="sm" onclick={() => (stepsOpen = true)}>
        <ListChecks /> Steps
      </Button>
    </div>

    <div class="flex min-w-0 flex-col gap-4">
      {#if wizard.syncError}
        <Alert tone="warning" title="Progress not saved">
          {wizard.syncError} Your work on this step is kept; we'll try again when you move on.
          {#snippet actions()}
            <Button
              size="sm"
              variant="outline"
              loading={wizard.syncing}
              onclick={() => wizard.retrySync()}>Retry now</Button
            >
          {/snippet}
        </Alert>
      {/if}

      <section
        class="flex flex-col rounded-2xl border bg-card shadow-xs"
        aria-labelledby="step-title"
      >
        <div class="flex flex-col gap-1.5 border-b px-5 py-5 sm:px-8 sm:py-6">
          <p
            class="text-xs font-medium text-muted-foreground tabular-nums lg:hidden"
            aria-hidden="true"
          >
            {currentLabel}
          </p>
          <h1
            id="step-title"
            bind:this={heading}
            tabindex="-1"
            class="text-2xl font-semibold tracking-tight text-balance text-foreground outline-none"
          >
            {COPY[wizard.current].title}
          </h1>
          <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">
            {COPY[wizard.current].lead}
          </p>
        </div>

        <div class="px-5 py-6 sm:px-8 sm:py-8">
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
                  {onLimit}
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
                  canReadCredentials={can?.readCredentials ?? false}
                  canSaveHours={can?.saveHours ?? false}
                  onGoTo={(id) => wizard.go(id)}
                />
              {/if}
            </div>
          {/key}
        </div>

        <div
          class="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-b-2xl border-t bg-card/95 px-5 py-4 backdrop-blur-sm sm:px-8"
        >
          {#if wizard.previous && wizard.business}
            <Button
              variant="ghost"
              disabled={busy || launching}
              onclick={() => wizard.go(wizard.previous!)}
            >
              <ArrowLeft /> Back
            </Button>
          {:else if !wizard.business}
            <Button variant="ghost" href={cancelHref}>Cancel</Button>
          {/if}
          <div class="ml-auto flex items-center gap-2">
            {#if canSkip}
              <Button variant="ghost" disabled={busy} onclick={() => wizard.skip()}
                >Skip for now</Button
              >
            {/if}
            <Button loading={busy || launching} onclick={primary}>
              {primaryLabel}
              {#if !busy && !launching && wizard.current !== 'launch'}<ArrowRight />{/if}
            </Button>
          </div>
        </div>
      </section>
    </div>
  </div>
</div>

<p class="sr-only" aria-live="polite">{announcement}</p>

<Sheet.Root bind:open={stepsOpen}>
  <Sheet.Content side="bottom" class="px-4 pt-6 pb-6">
    <Sheet.Header class="px-2.5">
      <Sheet.Title>Setup steps</Sheet.Title>
      <Sheet.Description>{wizard.progress.label}</Sheet.Description>
    </Sheet.Header>
    <Stepper
      class="mt-4"
      label="Setup steps"
      steps={wizard.steps}
      onSelect={wizard.business
        ? (id) => {
            stepsOpen = false;
            void wizard.go(id as OnboardingStepId);
          }
        : undefined}
    />
  </Sheet.Content>
</Sheet.Root>
