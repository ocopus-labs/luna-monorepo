<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import SetupWizard from '$lib/onboarding/SetupWizard.svelte';
  import type { SetupGate } from '$lib/onboarding/types';
  import AppFrame from '$lib/shell/AppFrame.svelte';
  import Brand from '$lib/shell/Brand.svelte';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;

  const gate = $derived<SetupGate | null>(data.gate ?? null);
</script>

<svelte:head><title>{m.onboarding_head_title({ app: appName })}</title></svelte:head>

{#if gate}
  <AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
    <a
      href="/dashboard"
      class="-m-1 self-start rounded-lg p-1"
      aria-label={m.onboarding_all_businesses({ app: appName })}
    >
      <Brand name={appName} />
    </a>
    <main class="flex flex-1 items-start justify-center pt-16 sm:items-center sm:pt-0">
      <div class="flex w-full max-w-md flex-col items-start gap-5">
        <span
          class="flex size-11 items-center justify-center rounded-xl border bg-card text-muted-foreground"
          aria-hidden="true"
        >
          <Icon name="lock" class="size-5" />
        </span>
        {#if gate?.kind === 'not-franchise-owner'}
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground">
              {m.onboarding_gate_franchise_title()}
            </h1>
            <p class="text-sm leading-6 text-muted-foreground">
              {m.onboarding_gate_franchise_body()}
            </p>
          </div>
          <Button
            href={gate.franchiseSlug
              ? `/franchise/${encodeURIComponent(gate.franchiseSlug)}/locations`
              : '/dashboard'}
            variant="outline"
          >
            <Icon name="arrow-left" />
            {m.common_back()}
          </Button>
        {:else if gate?.kind === 'not-yours'}
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground">
              {m.onboarding_gate_not_yours_title()}
            </h1>
            <p class="text-sm leading-6 text-muted-foreground">
              {m.onboarding_gate_not_yours_body()}
            </p>
          </div>
          <Button href="/dashboard" variant="outline"
            ><Icon name="arrow-left" /> {m.onboarding_back_to_businesses()}</Button
          >
        {/if}
      </div>
    </main>
  </AppFrame>
{:else}
  {#key data.business?.id ?? 'new'}
    <SetupWizard
      user={data.user}
      business={data.business ?? null}
      onboarding={'onboarding' in data ? (data.onboarding ?? null) : null}
      can={'can' in data ? (data.can ?? null) : null}
      mode={data.mode}
      deletionPending={!!data.deletion}
    />
  {/key}
{/if}
