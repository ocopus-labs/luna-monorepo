<script lang="ts">
  import { accountDate } from '$lib/account/time.svelte';
  import {
    STORAGE_KEYS,
    USAGE_METRICS,
    USAGE_METRIC_LIMIT,
    browserStorage,
    canStartCheckout,
    cancelSubscription,
    changePlan,
    exceededLimits,
    fetchAccountUsage,
    fetchBusinesses,
    fetchPlans,
    fetchPortalUrl,
    fetchSubscription,
    isFreePlan,
    mayFollowChangePlanCheckout,
    queryKeys,
    readStored,
    removeStored,
    resumeSubscription,
    startCheckout,
    toPresentedError,
    writeStored,
    type Plan,
    type PlanAction,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, ErrorState, Icon, Skeleton, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import PlanCards from '$lib/account/billing/PlanCards.svelte';
  import PlanSummary from '$lib/account/billing/PlanSummary.svelte';
  import UsageMeters from '$lib/account/billing/UsageMeters.svelte';
  import { METRIC_COPY } from '$lib/account/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  // PRD 18 §5.6. The plan state is read uncached and again on focus and after
  // every action (BIL-FR-01); checkout only starts without a paid plan
  // (BIL-FR-03); invoices stay with the provider (BIL-FR-11, -14).
  let { data }: PageProps = $props();
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const me = createQuery(() => ({
    queryKey: queryKeys.account.subscription(),
    queryFn: () => fetchSubscription(client),
    staleTime: 0,
    refetchOnWindowFocus: true,
  }));
  const plans = createQuery(() => ({
    queryKey: queryKeys.account.plans(),
    queryFn: () => fetchPlans(client),
  }));
  const usage = createQuery(() => ({
    queryKey: queryKeys.account.usage(),
    queryFn: () => fetchAccountUsage(client),
    staleTime: 0,
  }));
  const businesses = createQuery(() => ({
    queryKey: queryKeys.account.businesses(),
    queryFn: () => fetchBusinesses(client),
  }));
  const meSection = sectionState(
    () => me,
    () => ({ isEmpty: () => false }),
  );
  const plansSection = sectionState(() => plans);
  const usageSection = sectionState(
    () => usage,
    () => ({ isEmpty: () => false }),
  );

  // A checkout or change still being confirmed (BIL-FR-07): cleared once the
  // plan arrives or after 24 h.
  let pendingTarget = $state<string | null>(null);
  $effect(() => {
    const stored = readStored<{ slug: string }>(
      browserStorage(),
      STORAGE_KEYS.billingTarget,
      data.user.id,
    );
    if (stored && me.data?.plan.slug === stored.slug) {
      removeStored(browserStorage(), STORAGE_KEYS.billingTarget, data.user.id);
      pendingTarget = null;
    } else {
      pendingTarget = stored?.slug ?? null;
    }
  });

  const graceBusinesses = $derived(
    (businesses.data ?? []).filter(
      (b) => b.featureGraceExpiresAt && new Date(b.featureGraceExpiresAt).getTime() > Date.now(),
    ),
  );
  const freePlan = $derived(plans.data?.find((p) => isFreePlan(p)) ?? null);
  const freeExceeded = $derived(freePlan ? exceededLimits(freePlan, usage.data ?? null) : []);
  const endDate = $derived(
    me.data?.currentPeriodEnd ? accountDate(me.data.currentPeriodEnd) : null,
  );

  let busySlug = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let changeTarget = $state<Plan | null>(null);
  let changeOpen = $state(false);
  let cancelOpen = $state(false);
  let resuming = $state(false);
  let openingPortal = $state(false);

  async function refreshPlan() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.account.subscription() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.usage() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.account.businesses() }),
    ]);
  }

  function rememberTarget(slug: string) {
    writeStored(browserStorage(), STORAGE_KEYS.billingTarget, { slug }, data.user.id);
  }

  async function choose(plan: Plan, action: PlanAction) {
    actionError = null;
    const current = me.data;
    if (!current) return;
    if (action.kind === 'cancel') {
      cancelOpen = true;
      return;
    }
    if (action.kind === 'change') {
      changeTarget = plan;
      changeOpen = true;
      return;
    }
    if (action.kind !== 'checkout') return;
    // BIL-FR-03: re-checked on the live state, not on the button's.
    if (!canStartCheckout(current)) {
      actionError =
        'You already have a paid plan. Switch plans instead of starting a new checkout.';
      return;
    }
    busySlug = plan.slug;
    try {
      const url = await startCheckout(client, plan.slug);
      rememberTarget(plan.slug);
      window.location.assign(url);
    } catch (error) {
      actionError = toPresentedError(error).message;
      busySlug = null;
    }
  }

  async function confirmChange() {
    const current = me.data;
    const target = changeTarget;
    if (!current || !target) return;
    const result = await changePlan(client, target.slug);
    if (result.kind === 'changed') {
      rememberTarget(target.slug);
      await goto(`/dashboard/subscriptions/result?from=change`);
      return;
    }
    // BIL-FR-02: a checkout is followed only from free or canceled (IDT-11).
    if (!mayFollowChangePlanCheckout(current)) {
      throw new Error(
        `We couldn’t change your plan in place. Email ${env.PUBLIC_SUPPORT_EMAIL} and we’ll switch it for you.`,
      );
    }
    rememberTarget(target.slug);
    window.location.assign(result.checkoutUrl);
  }

  async function confirmCancel() {
    await cancelSubscription(client);
    await refreshPlan();
    toast.success('Cancellation scheduled', {
      description: endDate ? `You keep your plan until ${endDate}.` : undefined,
    });
  }

  async function resume() {
    resuming = true;
    actionError = null;
    try {
      await resumeSubscription(client);
      await refreshPlan();
      toast.success('Your plan will renew as usual');
    } catch (error) {
      actionError = toPresentedError(error).message;
    } finally {
      resuming = false;
    }
  }

  /** BIL-FR-11: open the tab synchronously so popup blockers allow it. */
  async function openPortal() {
    actionError = null;
    openingPortal = true;
    const tab = window.open('', '_blank');
    try {
      const url = await fetchPortalUrl(client);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.assign(url);
      }
    } catch (error) {
      tab?.close();
      actionError = toPresentedError(error).message;
    } finally {
      openingPortal = false;
    }
  }

  const raised = 'bg-accent-panel-raised text-foreground shadow-xs hover:bg-accent-panel-raised/90';
  const onPanel =
    'text-accent-panel-foreground hover:bg-accent-panel-foreground/10 hover:text-accent-panel-foreground';
</script>

<svelte:head><title>Plan and billing · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#snippet sectionHead(id: string, title: string, description: string)}
  <div class="flex flex-col gap-1">
    <h2 {id} class="text-base font-semibold text-foreground">{title}</h2>
    <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">{description}</p>
  </div>
{/snippet}

<div class="flex flex-col">
  <PageHeader
    title="Plan and billing"
    lead="Your plan covers every business you own. Prices are in Indian rupees."
  />

  <div class="flex flex-col gap-4">
    {#if actionError}
      <Alert tone="destructive">{actionError}</Alert>
    {/if}

    {#if me.data?.status === 'past_due'}
      <Alert tone="destructive" title="Your last payment didn’t go through">
        Update your payment method to keep {me.data.plan.name}. Plan changes are paused until it’s
        fixed, and your usage counts against the Free plan’s limits meanwhile.
      </Alert>
    {/if}

    {#each graceBusinesses as b (b.id)}
      <Alert tone="warning" title="Extras on {b.name} are read-only">
        You can view them until {accountDate(b.featureGraceExpiresAt!)}; after that they turn off.
        Choose a plan that includes them to keep editing.
      </Alert>
    {/each}

    {#if meSection.current.status === 'loading'}
      <div
        class="flex flex-col gap-6 rounded-2xl bg-muted p-6 sm:p-8"
        aria-busy="true"
        aria-label="Loading your plan"
      >
        <Skeleton class="h-3 w-24 bg-border" />
        <Skeleton class="h-10 w-40 bg-border" />
        <div class="grid gap-4 border-t pt-5 sm:grid-cols-3">
          <Skeleton class="h-8 bg-border" /><Skeleton class="h-8 bg-border" /><Skeleton
            class="h-8 bg-border"
          />
        </div>
      </div>
    {:else if meSection.current.status === 'error'}
      <ErrorState
        level={2}
        title="Couldn’t load your plan"
        message={meSection.current.error.message}
        onRetry={() => me.refetch()}
        retrying={me.isFetching}
      />
    {:else if me.data}
      {@const current = me.data}
      <PlanSummary me={current} plans={plans.data ?? null}>
        {#snippet actions()}
          {#if current.status === 'past_due'}
            <Button class={raised} loading={openingPortal} onclick={openPortal}>
              Update payment method <Icon name="arrow-up-right" size={16} />
            </Button>
          {:else if current.cancelAtPeriodEnd}
            <Button class={raised} loading={resuming} onclick={resume}>
              <Icon name="undo" size={16} /> Keep {current.plan.name}
            </Button>
            <p class="self-center text-sm text-accent-panel-foreground/80">
              You move to Free{endDate ? ` on ${endDate}` : ''}.
            </p>
          {:else if isFreePlan(current.plan)}
            <Button class={raised} href="#plans">Compare plans</Button>
          {:else}
            <Button class={raised} href="#plans">Change plan</Button>
            <Button variant="ghost" class={onPanel} onclick={() => (cancelOpen = true)}
              >Cancel plan</Button
            >
          {/if}
        {/snippet}
      </PlanSummary>
      {#if pendingTarget}
        <Alert tone="info" title="Confirming your plan change">
          We’re waiting for the payment provider to confirm. This page updates when it does.
          {#snippet actions()}
            <Button size="sm" variant="outline" href="/dashboard/subscriptions/result?from=billing"
              >Check status</Button
            >
          {/snippet}
        </Alert>
      {/if}
    {/if}
  </div>

  <section aria-labelledby="usage" class="mt-12 flex flex-col gap-5 border-t pt-8">
    {@render sectionHead('usage', 'Usage', 'What you use now, against your plan’s limits.')}
    {#if usageSection.current.status === 'loading'}
      <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading usage">
        {#each [0, 1, 2] as i (i)}
          <li class="grid items-center gap-6 py-4 sm:grid-cols-[13rem_minmax(0,1fr)_auto]">
            <Skeleton class="h-4 w-28" /><Skeleton class="h-2 w-full" /><Skeleton
              class="h-6 w-16"
            />
          </li>
        {/each}
      </ul>
    {:else if usageSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load your usage"
        message={usageSection.current.error.message}
        onRetry={() => usage.refetch()}
        retrying={usage.isFetching}
      />
    {:else if usage.data}
      {#if me.data?.status === 'past_due'}
        <p class="text-sm text-muted-foreground">
          While the payment is failing, these are the Free plan’s limits.
        </p>
      {/if}
      <UsageMeters usage={usage.data} />
    {/if}
  </section>

  <section
    aria-labelledby="plans"
    class="mt-12 flex scroll-mt-6 flex-col gap-5 border-t pt-8"
    id="plans-section"
  >
    {@render sectionHead(
      'plans',
      'Plans',
      'Upgrades start right away. Switching between paid plans is charged or credited on the spot, pro rata.',
    )}
    {#if plansSection.current.status === 'loading' || meSection.current.status === 'loading'}
      <div
        class="grid gap-3 md:grid-cols-2 xl:grid-cols-3"
        aria-busy="true"
        aria-label="Loading plans"
      >
        {#each [0, 1, 2] as i (i)}
          <div class="flex flex-col gap-4 rounded-xl border p-5">
            <Skeleton class="h-5 w-24" /><Skeleton class="h-8 w-32" />
            <Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-4/5" /><Skeleton
              class="h-11 w-full"
            />
          </div>
        {/each}
      </div>
    {:else if plansSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load the plans"
        message={plansSection.current.error.message}
        onRetry={() => plans.refetch()}
        retrying={plans.isFetching}
      />
    {:else if plansSection.current.status === 'empty'}
      <p class="text-sm text-muted-foreground">
        No plans are on sale right now. Email <a
          class="font-medium text-primary underline-offset-4 hover:underline"
          href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
        > to change your plan.
      </p>
    {:else if plans.data && me.data}
      <PlanCards
        plans={plans.data}
        me={me.data}
        usage={usage.data ?? null}
        {pendingTarget}
        {busySlug}
        supportEmail={env.PUBLIC_SUPPORT_EMAIL}
        onChoose={choose}
      />
    {/if}
  </section>

  <section
    aria-labelledby="invoices"
    class="mt-12 flex scroll-mt-6 flex-col gap-5 border-t pt-8"
    id="invoices-section"
  >
    {@render sectionHead(
      'invoices',
      'Invoices and payment method',
      'Invoices, receipts and the card or UPI you pay with are kept by our payment provider, Dodo Payments.',
    )}
    {#if me.data?.hasBillingAccount}
      <div class="flex flex-wrap items-center justify-between gap-4 border-y py-4">
        <div class="flex items-center gap-3">
          <span
            class="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground"
            aria-hidden="true"><Icon name="receipts" size={20} /></span
          >
          <div>
            <p class="text-sm font-medium text-foreground">Billing portal</p>
            <p class="text-sm text-muted-foreground">
              Download invoices or change how you pay. Opens in a new tab.
            </p>
          </div>
        </div>
        <Button variant="outline" loading={openingPortal} onclick={openPortal}>
          Open billing portal <Icon name="arrow-up-right" size={16} />
        </Button>
      </div>
    {:else if me.data}
      <div class="flex flex-wrap items-center justify-between gap-4 border-y py-4">
        <p class="text-sm text-muted-foreground">
          No invoices yet. They appear in the billing portal after your first payment.
        </p>
        <Button variant="outline" href="#plans">See plans</Button>
      </div>
    {/if}
  </section>
</div>

<ConfirmDialog
  bind:open={changeOpen}
  title="Switch to {changeTarget?.name ?? ''}?"
  description="The change starts now. The difference for the rest of this period is charged or credited right away."
  confirmLabel="Switch to {changeTarget?.name ?? ''}"
  busyLabel="Switching…"
  onConfirm={confirmChange}
>
  {#if changeTarget}
    {@const over = exceededLimits(changeTarget, usage.data ?? null)}
    {#if over.length > 0}
      <ul class="flex flex-col gap-1 text-warning-soft-foreground">
        {#each over as e (e.metric)}
          <li>
            {METRIC_COPY[e.metric].exceeded(e.used, e.limit.kind === 'limited' ? e.limit.max : 0)}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={cancelOpen}
  title="Cancel {me.data?.plan.name ?? 'your plan'}?"
  description={endDate
    ? `You keep ${me.data?.plan.name} until ${endDate}. You won’t be charged again.`
    : 'You won’t be charged again.'}
  confirmLabel="Cancel at period end"
  busyLabel="Cancelling…"
  cancelLabel="Keep my plan"
  tone="destructive"
  onConfirm={confirmCancel}
>
  <div class="flex flex-col gap-3">
    <p>After that you move to Free{freePlan ? ':' : '.'}</p>
    {#if freePlan}
      <ul class="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        {#each USAGE_METRICS as metric (metric)}
          {@const limit = freePlan.limits[USAGE_METRIC_LIMIT[metric]]}
          <li>
            {limit.kind === 'not-included'
              ? `${METRIC_COPY[metric].label}: not included`
              : METRIC_COPY[metric].limit(limit.kind === 'unlimited' ? null : limit.max)}
          </li>
        {/each}
      </ul>
    {/if}
    <p>
      Extras on your businesses that Free doesn’t include become read-only for 7 days, then turn
      off.
    </p>
    {#if freeExceeded.length > 0}
      <p class="text-warning-soft-foreground">
        You’re over Free’s limits for {freeExceeded
          .map((e) => METRIC_COPY[e.metric].label.toLowerCase())
          .join(' and ')}.
      </p>
    {/if}
  </div>
</ConfirmDialog>
