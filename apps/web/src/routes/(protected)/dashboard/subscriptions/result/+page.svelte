<script lang="ts">
  import {
    RESULT_POLL_BUDGET_MS,
    billingKeys,
    billingTargetKey,
    browserStorage,
    businessResultOutcome,
    fetchAccountBilling,
    fetchBusinessBilling,
    readStored,
    removeStored,
    resultPollDelay,
    type BusinessBilling,
    type BusinessResultOutcome,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, Icon, Progress, Spinner } from '@ocopus/ui';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { billingDate } from '$lib/billing/copy';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  // pa23 (PRD 18 BIL-FR-08, per business): confirm from this business's own
  // plan, uncached, with backoff for up to 2 minutes. Success only when it
  // shows the target plan; running out of time is "still processing", never
  // "cancelled".
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const params = page.url.searchParams;
  const businessId = params.get('business');
  const dodoStatus = params.get('status');
  const from = params.get('from');

  // The business's name and its billing page, from the owner's list.
  const account = createQuery(() => ({
    queryKey: billingKeys.account(),
    queryFn: () => fetchAccountBilling(client),
    enabled: !!businessId,
  }));
  const row = $derived(account.data?.businesses.find((b) => b.businessId === businessId) ?? null);
  const billingHref = $derived(
    row ? `${tenantBase(row.type, row.slug)}/settings/billing` : '/dashboard/billing',
  );
  const businessName = $derived(row?.name ?? 'this business');

  let target = $state<string | null>(params.get('plan'));
  let outcome = $state<BusinessResultOutcome>({ kind: 'pending' });
  let elapsed = $state(0);
  let checking = $state(false);
  let offline = $state(false);
  /** A 4xx (not this business's owner, unknown business): stop, say why. */
  let failure = $state<string | null>(null);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = 0;
  let attempt = 0;
  let stopped = false;

  async function check(): Promise<void> {
    if (!businessId) return;
    checking = true;
    let billing: BusinessBilling | null;
    try {
      billing = await fetchBusinessBilling(client, businessId);
    } catch (error) {
      const presented = toPresentedError(error);
      const status = presented.status ?? 0;
      if (status >= 400 && status < 500 && status !== 429) {
        stopped = true;
        checking = false;
        failure = presented.message;
        return;
      }
      billing = null;
    }
    checking = false;
    elapsed = Date.now() - started;
    outcome = businessResultOutcome({
      billing,
      target,
      dodoStatus,
      elapsedMs: elapsed,
      budgetMs: RESULT_POLL_BUDGET_MS,
    });
    if (outcome.kind === 'confirmed' || outcome.kind === 'scheduled') await confirmed();
  }

  async function confirmed() {
    if (businessId) removeStored(browserStorage(), billingTargetKey(businessId), data.user.id);
    await queryClient.invalidateQueries({ queryKey: billingKeys.account() });
    if (businessId) await queryClient.invalidateQueries({ queryKey: billingKeys.all(businessId) });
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
    if (!businessId) return;
    target ??=
      readStored<{ slug: string }>(browserStorage(), billingTargetKey(businessId), data.user.id)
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

{#snippet mark(
  tone: 'muted' | 'success' | 'destructive' | 'warning',
  icon: 'check-circle' | 'error' | 'minus-circle' | 'waiting' | null,
)}
  <span
    class="flex size-12 items-center justify-center rounded-xl {tone === 'success'
      ? 'bg-success-soft text-success-soft-foreground'
      : tone === 'destructive'
        ? 'bg-destructive-soft text-destructive-soft-foreground'
        : tone === 'warning'
          ? 'bg-warning-soft text-warning-soft-foreground'
          : 'bg-muted text-muted-foreground'}"
    aria-hidden="true"
  >
    {#if icon}<Icon name={icon} variant="duotone" size={24} />{:else}<Spinner />{/if}
  </span>
{/snippet}

{#snippet heading(title: string, body: string)}
  <div class="flex flex-col gap-2">
    <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
      {title}
    </h1>
    <p class="text-sm leading-6 text-pretty text-muted-foreground">{body}</p>
  </div>
{/snippet}

<div class="flex flex-1 items-start justify-center pt-6 sm:items-center sm:pt-0">
  <section
    class="flex w-full max-w-md flex-col items-start gap-5"
    aria-labelledby="result-title"
    aria-live="polite"
  >
    {#if !businessId}
      {@render mark('muted', 'minus-circle')}
      {@render heading(
        'Which business was this for?',
        'This link doesn’t name a business. Each business has its own plan; check them on the billing page.',
      )}
      <Button href="/dashboard/billing">See your plans</Button>
    {:else if failure}
      {@render mark('muted', 'minus-circle')}
      {@render heading('We can’t show this business’s plan', failure)}
      <Button href="/dashboard/billing">See your plans</Button>
    {:else if outcome.kind === 'pending'}
      {@render mark('muted', null)}
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          Confirming the plan for {businessName}…
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          {from === 'change'
            ? 'The change is with our payment provider. This usually takes a few seconds.'
            : 'We’re waiting for the payment provider to confirm the payment. Keep this page open.'}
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
      {@render mark('success', 'check-circle')}
      {@render heading(
        `${businessName} is on ${outcome.planName}`,
        'The new plan is live for this business only; your other businesses keep their own plans. The invoice is on its billing page.',
      )}
      <div class="flex flex-wrap gap-2">
        <Button href={row ? tenantBase(row.type, row.slug) : '/dashboard'}
          >Open {row ? row.name : 'your businesses'}</Button
        >
        <Button href={billingHref} variant="outline">See billing</Button>
      </div>
    {:else if outcome.kind === 'scheduled'}
      {@render mark('success', 'check-circle')}
      {@render heading(
        'AutoPay approved',
        `${businessName} stays on its trial until ${outcome.firstChargeAt ? billingDate(outcome.firstChargeAt) : 'the trial ends'}. The paid plan starts then, with the first debit; nothing is charged before it. You’ll get the GST invoice by email.`,
      )}
      <div class="flex flex-wrap gap-2">
        <Button href={row ? tenantBase(row.type, row.slug) : '/dashboard'}
          >Open {row ? row.name : 'your businesses'}</Button
        >
        <Button href={billingHref} variant="outline">See billing</Button>
      </div>
    {:else if outcome.kind === 'payment-failed'}
      {@render mark('destructive', 'error')}
      {@render heading(
        'The payment didn’t go through',
        `The plan for ${businessName} hasn’t changed. Try another card or UPI ID from its billing page.`,
      )}
      <div class="flex flex-wrap gap-2">
        <Button href={billingHref}>Back to billing</Button>
        <Button href="mailto:{env.PUBLIC_SUPPORT_EMAIL}" variant="ghost">Contact support</Button>
      </div>
    {:else if outcome.kind === 'cancelled'}
      {@render mark('muted', 'minus-circle')}
      {@render heading(
        'Checkout cancelled',
        `You weren’t charged, and ${businessName} is on the same plan.`,
      )}
      <div class="flex flex-wrap gap-2">
        <Button href="{billingHref}#plans">Back to plans</Button>
        <Button href="/dashboard" variant="ghost">Your businesses</Button>
      </div>
    {:else}
      {@render mark('warning', 'waiting')}
      <div class="flex flex-col gap-2">
        <h1 id="result-title" class="text-2xl font-semibold tracking-[-0.02em] text-foreground">
          Still processing
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          The payment provider hasn’t confirmed yet. Nothing is lost: if you paid, the plan for
          {businessName} changes as soon as it does. Check again in a minute, or email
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
        <Button href={billingHref} variant="outline">Back to billing</Button>
      </div>
    {/if}
  </section>
</div>
