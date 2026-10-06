<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import SetupWizard from '$lib/onboarding/SetupWizard.svelte';
  import type { SetupGate } from '$lib/onboarding/types';
  import AppFrame from '$lib/shell/AppFrame.svelte';
  import Brand from '$lib/shell/Brand.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;

  // A location limit hit on create (race with the pre-check) shows the same
  // upgrade state as the pre-check, with the server's message (ONB-FR-02).
  let raceGate = $state<{ message: string } | null>(null);
  const gate = $derived<SetupGate | null>(data.gate ?? null);
</script>

<svelte:head><title>Set up your business · {appName}</title></svelte:head>

{#if gate || raceGate}
  <AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
    <a
      href="/dashboard"
      class="-m-1 self-start rounded-lg p-1"
      aria-label="{appName}, all businesses"
    >
      <Brand name={appName} />
    </a>
    <main class="flex flex-1 items-start justify-center pt-16 sm:items-center sm:pt-0">
      <div class="flex w-full max-w-md flex-col items-start gap-5">
        <span
          class="flex size-11 items-center justify-center rounded-xl border bg-card text-muted-foreground"
          aria-hidden="true"
        >
          {#if gate?.kind === 'not-yours' || gate?.kind === 'not-franchise-owner'}<Icon
              name="lock"
              class="size-5"
            />{:else}<Icon name="store" class="size-5" />{/if}
        </span>
        {#if raceGate || gate?.kind === 'limit'}
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground">
              You've reached your plan's business limit
            </h1>
            <p class="text-sm leading-6 text-muted-foreground">
              {#if raceGate}
                {raceGate.message}
              {:else if gate?.kind === 'limit'}
                Your plan includes {gate.limit} business{gate.limit === 1 ? '' : 'es'} and you have
                {gate.count}. Upgrade to add another; nothing is charged until you confirm.
              {/if}
            </p>
          </div>
          <div class="flex flex-wrap gap-3">
            <Button href="/dashboard/billing">See plans</Button>
            <Button href="/dashboard" variant="ghost"
              ><Icon name="arrow-left" /> Back to businesses</Button
            >
          </div>
        {:else if gate?.kind === 'not-franchise-owner'}
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground">
              Only the franchise owner can add locations
            </h1>
            <p class="text-sm leading-6 text-muted-foreground">
              Ask an owner of this franchise to add the location, or to make you an owner.
            </p>
          </div>
          <Button
            href={gate.franchiseSlug
              ? `/franchise/${encodeURIComponent(gate.franchiseSlug)}/locations`
              : '/dashboard'}
            variant="outline"
          >
            <Icon name="arrow-left" /> Back
          </Button>
        {:else if gate?.kind === 'not-yours'}
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight text-foreground">
              You can't set up this business
            </h1>
            <p class="text-sm leading-6 text-muted-foreground">
              It isn't yours, or you no longer own it. Your own businesses are on the dashboard.
            </p>
          </div>
          <Button href="/dashboard" variant="outline"
            ><Icon name="arrow-left" /> Back to businesses</Button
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
      onLimit={(message) => (raceGate = { message })}
      deletionPending={!!data.deletion}
    />
  {/key}
{/if}
