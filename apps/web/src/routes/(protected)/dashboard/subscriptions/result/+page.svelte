<script lang="ts">
  import {
    RESULT_POLL_BUDGET_MS,
    STORAGE_KEYS,
    browserStorage,
    fetchSubscription,
    readStored,
    removeStored,
    resultOutcome,
    resultPollDelay,
    type ResultOutcome,
    type Subscription,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, Icon, Progress, Spinner } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  // PRD 18 BIL-FR-08: confirm the plan from the server, uncached, with
  // backoff for up to 2 minutes. Success only on the target plan; running
  // out of time is "still processing", never "cancelled".
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const dodoStatus = page.url.searchParams.get('status');
  const from = page.url.searchParams.get('from');
  let target = $state<string | null>(null);
  let outcome = $state<ResultOutcome>({ kind: 'pending' });
  let elapsed = $state(0);
  let checking = $state(false);
  let offline = $state(false);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = 0;
  let attempt = 0;
  let stopped = false;

  async function check(): Promise<void> {
    checking = true;
    let me: Subscription | null;
    try {
      me = await fetchSubscription(client);
    } catch {
      me = null;
    }
    checking = false;
    elapsed = Date.now() - started;
    outcome = resultOutcome({ me, target, dodoStatus, elapsedMs: elapsed });
    if (outcome.kind === 'confirmed') await confirmed();
  }

  async function confirmed() {
    removeStored(browserStorage(), STORAGE_KEYS.billingTarget, data.user.id);
    await queryClient.invalidateQueries({ queryKey: ['account'] });
    await invalidateAll();
  }

  function schedule() {
    clearTimeout(timer);
    if (stopped || outcome.kind !== 'pending') return;
    if (!navigator.onLine) {
      offline = true;
      return;
    }
    timer = setTimeout(async () => {
      await check();
      attempt += 1;
      schedule();
    }, resultPollDelay(attempt));
  }

  async function restart() {
    started = Date.now();
    attempt = 0;
    outcome = { kind: 'pending' };
    await check();
    schedule();
  }

  $effect(() => {
    target =
      readStored<{ slug: string }>(browserStorage(), STORAGE_KEYS.billingTarget, data.user.id)
        ?.slug ?? null;
    started = Date.now();
    void check().then(schedule);
    const online = () => {
      offline = false;
      schedule();
    };
    window.addEventListener('online', online);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  });

  const waited = $derived(Math.min(elapsed, RESULT_POLL_BUDGET_MS));
</script>

<svelte:head><title>Your plan · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-1 items-start justify-center pt-6 sm:items-center sm:pt-0">
  <section
    class="flex w-full max-w-md flex-col items-start gap-5"
    aria-labelledby="result-title"
    aria-live="polite"
  >
    {#if outcome.kind === 'pending'}
      <span
        class="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <Spinner />
      </span>
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          Confirming your plan…
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          {from === 'change'
            ? 'Your change is with our payment provider. This usually takes a few seconds.'
            : 'We’re waiting for the payment provider to confirm your payment. Keep this page open.'}
          {#if offline}
            You’re offline; we’ll check again when you’re back.{/if}
        </p>
      </div>
      <Progress
        hatched
        value={waited}
        max={RESULT_POLL_BUDGET_MS}
        label="Waiting for confirmation"
        valueText="Checked {Math.round(waited / 1000)} seconds"
      />
    {:else if outcome.kind === 'confirmed'}
      <span
        class="flex size-12 items-center justify-center rounded-xl bg-success-soft text-success-soft-foreground"
        aria-hidden="true"
      >
        <Icon name="check-circle" variant="duotone" size={24} />
      </span>
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          You’re on {outcome.plan.name}
        </h1>
        <p class="text-sm leading-6 text-muted-foreground">
          Every business you own has the new plan now. A receipt is in the billing portal.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button href="/dashboard">Go to your businesses</Button>
        <Button href="/dashboard/billing" variant="outline">See billing</Button>
      </div>
    {:else if outcome.kind === 'payment-failed'}
      <span
        class="flex size-12 items-center justify-center rounded-xl bg-destructive-soft text-destructive-soft-foreground"
        aria-hidden="true"
      >
        <Icon name="error" variant="duotone" size={24} />
      </span>
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          The payment didn’t go through
        </h1>
        <p class="text-sm leading-6 text-muted-foreground">
          Your plan hasn’t changed. Try another card or UPI ID from the billing page.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button href="/dashboard/billing">Back to billing</Button>
        <Button href="mailto:{env.PUBLIC_SUPPORT_EMAIL}" variant="ghost">Contact support</Button>
      </div>
    {:else if outcome.kind === 'cancelled'}
      <span
        class="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <Icon name="minus-circle" variant="duotone" size={24} />
      </span>
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          Checkout cancelled
        </h1>
        <p class="text-sm leading-6 text-muted-foreground">
          You weren’t charged, and your plan is the same.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button href="/dashboard/billing#plans">Back to plans</Button>
        <Button href="/dashboard" variant="ghost">Your businesses</Button>
      </div>
    {:else}
      <span
        class="flex size-12 items-center justify-center rounded-xl bg-warning-soft text-warning-soft-foreground"
        aria-hidden="true"
      >
        <Icon name="waiting" variant="duotone" size={24} />
      </span>
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          Still processing
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          The payment provider hasn’t confirmed yet. Nothing is lost: if you paid, your plan changes
          as soon as it does. Check again in a minute, or email
          <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
          >.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button loading={checking} onclick={restart}
          ><Icon name="refresh" size={16} /> Check again</Button
        >
        <Button href="/dashboard/billing" variant="outline">Back to billing</Button>
      </div>
    {/if}
  </section>
</div>
