<script lang="ts">
  import {
    USAGE_METRICS,
    USAGE_METRIC_LIMIT,
    billingKeys,
    billingTargetKey,
    browserStorage,
    cancelBusinessPlan,
    changeBusinessPlan,
    confirmBusinessCheckout,
    exceededLimits,
    fetchBusinessBilling,
    fetchBusinessUsage,
    fetchPlanCatalog,
    isFreePlan,
    keepCurrentPlan,
    openBusinessPortal,
    readStored,
    removeStored,
    resumeBusinessPlan,
    startBusinessCheckout,
    toPresentedError,
    writeStored,
    ApiError,
    type AutopayGateway,
    type BusinessPlanAction,
    type Plan,
    type RazorpayCheckoutSession,
    type RazorpaySubscriptionResponse,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, ErrorState, Icon, Skeleton, toast } from '@ocopus/ui';
  import { goto, invalidate } from '$app/navigation';
  import { page } from '$app/state';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import AutopayCheckoutDialog from '$lib/billing/AutopayCheckoutDialog.svelte';
  import BillingDetailsForm from '$lib/billing/BillingDetailsForm.svelte';
  import InvoiceList from '$lib/billing/InvoiceList.svelte';
  import PlanCards from '$lib/billing/PlanCards.svelte';
  import PlanSummary from '$lib/billing/PlanSummary.svelte';
  import UsageMeters from '$lib/billing/UsageMeters.svelte';
  import { METRIC_COPY, billingDate } from '$lib/billing/copy';
  import { suggestedPlanSlug } from '$lib/onboarding/plan-intent';
  import { publicEnv } from '$lib/env';
  import { settingsWorkspace } from '$lib/settings/context.svelte';

  /**
   * Settings › Plan and billing (platform-admin §3.8, pa22): this business's
   * plan, read uncached and again on focus and after every action. Owners
   * check out (from Free or a trial), upgrade now, downgrade from the next
   * billing date, cancel to Free, resume, keep a plan over a scheduled
   * downgrade, open the payment portal, read invoices and edit the GST
   * billing details. Managers read the plan and usage only.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const queryClient = useQueryClient();
  const userId = $derived(page.data.user?.id as string | undefined);

  const billing = createQuery(() => ({
    queryKey: billingKeys.subscription(ws.businessId),
    queryFn: () => fetchBusinessBilling(ws.client, ws.businessId),
    staleTime: 0,
    refetchOnWindowFocus: true,
  }));
  const usage = createQuery(() => ({
    queryKey: billingKeys.usage(ws.businessId),
    queryFn: () => fetchBusinessUsage(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const catalog = createQuery(() => ({
    queryKey: billingKeys.plans(),
    queryFn: () => fetchPlanCatalog(ws.client),
  }));
  const billingSection = sectionState(
    () => billing,
    () => ({ isEmpty: () => false }),
  );
  const usageSection = sectionState(
    () => usage,
    () => ({ isEmpty: () => false }),
  );
  const plansSection = sectionState(
    () => catalog,
    () => ({ isEmpty: (c) => c.plans.length === 0 }),
  );

  const b = $derived(billing.data ?? null);
  const owner = $derived(b?.canManage === true);
  const plans = $derived(catalog.data?.plans ?? []);
  const freePlan = $derived(plans.find((p) => isFreePlan(p)) ?? null);
  /** Any paid plan with a payment product: the upgrade/downgrade rules apply. */
  const onSale = $derived(plans.some((p) => !isFreePlan(p) && p.purchasable === true));
  const endDate = $derived(b?.currentPeriodEnd ? billingDate(b.currentPeriodEnd) : null);
  // From the launch step when a plan was picked before sign-up (MKT-BE-1).
  const suggestedSlug = $derived(suggestedPlanSlug(page.url.searchParams.get('plan')));

  // A checkout still being confirmed (BIL-FR-07): cleared once this business
  // shows the target or after 24 h.
  let pendingTarget = $state<string | null>(null);
  $effect(() => {
    if (!userId || !b) return;
    const key = billingTargetKey(ws.businessId);
    const stored = readStored<{ slug: string }>(browserStorage(), key, userId);
    if (stored && b.hasPaidSubscription && b.billedPlan.slug === stored.slug) {
      removeStored(browserStorage(), key, userId);
      pendingTarget = null;
    } else {
      pendingTarget = stored?.slug ?? null;
    }
  });

  let busySlug = $state<string | null>(null);
  let actionError = $state<string | null>(null);
  let target = $state<{ plan: Plan; kind: 'upgrade' | 'downgrade' } | null>(null);
  let changeOpen = $state(false);
  let cancelOpen = $state(false);
  let resuming = $state(false);
  let keeping = $state(false);
  let openingPortal = $state(false);
  /** A Razorpay AutoPay checkout waiting for the owner (WEB-RZP-01). */
  let autopay = $state<{
    gateway: AutopayGateway;
    session: RazorpayCheckoutSession;
  } | null>(null);
  let autopayOpen = $state(false);
  const autopayCheckout = $derived(b?.razorpay?.checkout ?? null);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: billingKeys.all(ws.businessId) }),
      queryClient.invalidateQueries({ queryKey: billingKeys.account() }),
      // The shell's plan badge and banner come from the business context.
      invalidate(`app:business-context:${ws.slug}`),
    ]);
  }

  function rememberTarget(slug: string) {
    if (userId) writeStored(browserStorage(), billingTargetKey(ws.businessId), { slug }, userId);
  }

  const resultUrl = (slug: string, from: string) =>
    `/dashboard/subscriptions/result?business=${encodeURIComponent(ws.businessId)}&plan=${encodeURIComponent(slug)}&from=${from}`;

  async function choose(plan: Plan, action: BusinessPlanAction) {
    actionError = null;
    if (action.kind === 'cancel') {
      cancelOpen = true;
      return;
    }
    if (action.kind === 'upgrade' || action.kind === 'downgrade') {
      target = { plan, kind: action.kind };
      changeOpen = true;
      return;
    }
    if (action.kind !== 'checkout') return;
    busySlug = plan.slug;
    try {
      const checkout = await startBusinessCheckout(ws.client, ws.businessId, plan.slug);
      if (checkout.gateway === 'dodo') {
        rememberTarget(plan.slug);
        window.location.assign(checkout.url);
        return;
      }
      autopay = { gateway: checkout.gateway, session: checkout.session };
      autopayOpen = true;
    } catch (error) {
      actionError = toPresentedError(error).message;
    } finally {
      busySlug = null;
    }
  }

  /** The owner approved in Razorpay: verify, then wait for Razorpay's word. */
  async function autopayApproved(response: RazorpaySubscriptionResponse) {
    const slug = autopay?.session.planSlug ?? '';
    try {
      await confirmBusinessCheckout(ws.client, ws.businessId, response);
    } catch (error) {
      // A definitive refusal (forged or foreign response) is shown; anything
      // transient goes on to the result page, which waits for Razorpay.
      const status = error instanceof ApiError ? error.status : 0;
      if (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) throw error;
    }
    rememberTarget(slug);
    await goto(resultUrl(slug, 'checkout'));
  }
  const approvedPlanName = $derived(
    autopayCheckout
      ? (plans.find((p) => p.slug === autopayCheckout.planSlug)?.name ?? 'The plan')
      : null,
  );

  async function confirmChange() {
    const t = target;
    if (!t) return;
    const result = await changeBusinessPlan(ws.client, ws.businessId, t.plan.slug);
    if (result.status === 'changed') {
      rememberTarget(t.plan.slug);
      await goto(resultUrl(t.plan.slug, 'change'));
      return;
    }
    await refresh();
    toast.success(`Switching to ${t.plan.name}`, {
      description: result.effectiveAt
        ? `From ${billingDate(result.effectiveAt)}. Until then nothing changes.`
        : 'From the next billing date.',
    });
  }

  async function confirmCancel() {
    await cancelBusinessPlan(ws.client, ws.businessId);
    await refresh();
    toast.success('Cancellation scheduled', {
      description: endDate ? `This business keeps its plan until ${endDate}.` : undefined,
    });
  }

  async function run(flag: 'resume' | 'keep') {
    actionError = null;
    if (flag === 'resume') resuming = true;
    else keeping = true;
    try {
      if (flag === 'resume') await resumeBusinessPlan(ws.client, ws.businessId);
      else await keepCurrentPlan(ws.client, ws.businessId);
      await refresh();
      toast.success(
        flag === 'resume' ? 'The plan renews as usual' : `Staying on ${b?.billedPlan.displayName}`,
      );
    } catch (error) {
      actionError = toPresentedError(error).message;
    } finally {
      resuming = false;
      keeping = false;
    }
  }

  /** BIL-FR-11: open the tab synchronously so popup blockers allow it. */
  async function openPortal() {
    actionError = null;
    openingPortal = true;
    const tab = window.open('', '_blank');
    try {
      const url = await openBusinessPortal(ws.client, ws.businessId);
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

<svelte:head><title>Plan and billing · {ws.name} · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#snippet sectionHead(id: string, title: string, description: string)}
  <div class="flex flex-col gap-1">
    <h2 {id} class="scroll-mt-6 text-base font-semibold text-foreground">{title}</h2>
    <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">{description}</p>
  </div>
{/snippet}

{#snippet usageBlock(readOnly: boolean)}
  <section aria-labelledby="usage" class="mt-12 flex flex-col gap-5 border-t pt-8">
    {@render sectionHead('usage', 'Usage', `What ${ws.name} uses now, against its plan’s limits.`)}
    {#if usageSection.current.status === 'loading'}
      <ul class="flex flex-col divide-y border-y" aria-busy="true" aria-label="Loading usage">
        {#each [0, 1] as i (i)}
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
        title="Couldn’t load the usage"
        message={usageSection.current.error.message}
        onRetry={() => usage.refetch()}
        retrying={usage.isFetching}
        class="items-start text-left"
      />
    {:else if usage.data}
      <UsageMeters usage={usage.data} upgradeHref={readOnly ? null : '#plans'} />
    {/if}
  </section>
{/snippet}

{#snippet invoicesBlock(portal: boolean)}
  <section aria-labelledby="invoices" class="mt-12 flex scroll-mt-6 flex-col gap-5 border-t pt-8">
    {@render sectionHead(
      'invoices',
      'Invoices',
      'Every charge for this business with its GST tax invoice, including GST. Charges from before the move to our own billing link to the invoice Dodo Payments issued.',
    )}
    <InvoiceList client={ws.client} businessId={ws.businessId} />
    {#if portal}
      <div class="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <p class="text-sm text-muted-foreground">
          Change the card or UPI this business pays with in the billing portal.
        </p>
        <Button variant="outline" loading={openingPortal} onclick={openPortal}>
          Open billing portal <Icon name="arrow-up-right" size={16} />
        </Button>
      </div>
    {/if}
  </section>
{/snippet}

<div class="flex flex-col">
  <PageHeader
    title="Plan and billing"
    lead="Each business has its own plan. Prices are in Indian rupees."
  />

  <div class="flex flex-col gap-4">
    {#if actionError}
      <Alert tone="destructive">{actionError}</Alert>
    {/if}

    {#if billingSection.current.status === 'loading'}
      <div
        class="flex flex-col gap-6 rounded-2xl bg-accent-panel p-6 sm:p-8"
        aria-busy="true"
        aria-label="Loading the plan"
      >
        <Skeleton class="h-3 w-24 bg-accent-panel-foreground/15" />
        <Skeleton class="h-10 w-40 bg-accent-panel-foreground/15" />
        <div class="grid gap-4 border-t border-accent-panel-foreground/15 pt-5 sm:grid-cols-3">
          <Skeleton class="h-8 bg-accent-panel-foreground/15" /><Skeleton
            class="h-8 bg-accent-panel-foreground/15"
          /><Skeleton class="h-8 bg-accent-panel-foreground/15" />
        </div>
      </div>
    {:else if billingSection.current.status === 'error'}
      <ErrorState
        level={2}
        title="Couldn’t load the plan"
        message={billingSection.current.error.message}
        onRetry={() => billing.refetch()}
        retrying={billing.isFetching}
      />
    {:else if b}
      {@const current = b}
      {#if current.status === 'past_due' && owner}
        <Alert tone="destructive" title="The last payment didn’t go through">
          Update the payment method to keep {current.billedPlan.displayName}. Plan changes are
          paused until it’s fixed{current.pastDueEndsAt
            ? `; everything keeps working until ${billingDate(current.pastDueEndsAt)}`
            : ''}.
        </Alert>
      {/if}
      <PlanSummary
        billing={current}
        plans={catalog.data?.plans ?? null}
        catalog={catalog.data}
        businessType={ws.type}
      >
        {#snippet actions()}
          {#if !owner}
            <p class="flex items-start gap-2 text-sm text-accent-panel-foreground/85">
              <Icon name="lock" size={16} class="mt-0.5 shrink-0" />
              Ask {current.ownerName || 'the owner'} to change the plan.
            </p>
          {:else if current.status === 'past_due' && current.gateway !== 'razorpay'}
            <Button class={raised} loading={openingPortal} onclick={openPortal}>
              Update payment method <Icon name="arrow-up-right" size={16} />
            </Button>
          {:else if current.status === 'on_hold'}
            <Button class={raised} href="#plans">Choose a plan</Button>
            {#if current.hasBillingAccount}
              <Button variant="ghost" class={onPanel} loading={openingPortal} onclick={openPortal}
                >Update payment method</Button
              >
            {/if}
          {:else if current.cancelAtPeriodEnd && current.hasPaidSubscription && current.gateway !== 'razorpay'}
            <Button class={raised} loading={resuming} onclick={() => run('resume')}>
              <Icon name="undo" size={16} /> Keep {current.billedPlan.displayName}
            </Button>
            <p class="self-center text-sm text-accent-panel-foreground/80">
              This business moves to Free{endDate ? ` on ${endDate}` : ''}.
            </p>
          {:else if current.pendingPlan}
            <Button class={raised} loading={keeping} onclick={() => run('keep')}>
              <Icon name="undo" size={16} /> Keep {current.billedPlan.displayName}
            </Button>
            <Button variant="ghost" class={onPanel} href="#plans">Compare plans</Button>
          {:else if autopayCheckout?.state === 'authorized'}
            <Button class={raised} href="#plans">Compare plans</Button>
          {:else if (current.entitled === 'trial' || current.entitled === 'comp') && onSale}
            <Button class={raised} href="#plans">Choose a plan</Button>
          {:else if current.entitled === 'trial' || current.entitled === 'comp'}
            <Button class={raised} href="#plans">Compare plans</Button>
          {:else if !current.hasPaidSubscription}
            <Button class={raised} href="#plans">Compare plans</Button>
          {:else if current.gateway === 'razorpay'}
            <Button class={raised} href="#plans">Compare plans</Button>
          {:else}
            <Button class={raised} href="#plans">Change plan</Button>
            <Button variant="ghost" class={onPanel} onclick={() => (cancelOpen = true)}
              >Cancel plan</Button
            >
          {/if}
        {/snippet}
      </PlanSummary>
      {#if autopayCheckout?.state === 'authorized'}
        <Alert tone="success" title="AutoPay approved">
          {approvedPlanName} starts when the trial ends{autopayCheckout.firstChargeAt
            ? `, on ${billingDate(autopayCheckout.firstChargeAt)}`
            : ''}. That’s the first debit; nothing is charged before it. To cancel before then, stop
          it from your UPI app or bank{#if env.PUBLIC_SUPPORT_EMAIL}, or email
            <a
              class="font-medium text-primary underline-offset-4 hover:underline"
              href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
            >{/if}.
        </Alert>
      {:else if current.gateway === 'razorpay' && owner && current.hasPaidSubscription && !current.cancelAtPeriodEnd}
        <p class="flex items-start gap-2 text-sm text-muted-foreground">
          <Icon name="mail" size={16} class="mt-0.5 shrink-0" />
          <span>
            To change or cancel this AutoPay plan{#if env.PUBLIC_SUPPORT_EMAIL}, email
              <a
                class="font-medium text-primary underline-offset-4 hover:underline"
                href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
              >. You can also stop it{:else}, stop it{/if} from your UPI app or bank; the plan then runs
            to the end of the paid month.
          </span>
        </p>
      {/if}
      {#if pendingTarget && owner && autopayCheckout?.state !== 'authorized'}
        <Alert tone="info" title="Confirming the new plan">
          We’re waiting for the payment provider to confirm. This page updates when it does.
          {#snippet actions()}
            <Button size="sm" variant="outline" href={resultUrl(pendingTarget!, 'billing')}
              >Check status</Button
            >
          {/snippet}
        </Alert>
      {/if}
    {/if}
  </div>

  {#if b && !owner}
    {@render usageBlock(true)}
    {#if ws.access.billingInvoices}{@render invoicesBlock(false)}{/if}
  {:else if b}
    {@render usageBlock(false)}

    <section
      aria-labelledby="plans"
      class="mt-12 flex scroll-mt-6 flex-col gap-5 border-t pt-8"
      id="plans-section"
    >
      {@render sectionHead(
        'plans',
        'Plans',
        onSale && b.gateway !== 'razorpay' && !b.hasPaidSubscription
          ? 'Pay monthly with UPI AutoPay or a card. You approve it once in your UPI app or with your card’s OTP, and get a GST invoice after every debit.'
          : onSale && b.gateway === 'dodo'
            ? 'Upgrades start now and the difference is charged right away. A cheaper plan starts on the next billing date.'
            : 'What each plan adds for this business. Every plan includes GST billing and kitchen tickets.',
      )}
      {#if plansSection.current.status === 'loading'}
        <div class="@container flex flex-col gap-5" aria-busy="true" aria-label="Loading plans">
          <Skeleton class="h-10 w-64 rounded-lg" />
          <div class="grid gap-3 @xl:grid-cols-2 @[60rem]:grid-cols-4">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex flex-col gap-4 rounded-xl border p-5">
                <Skeleton class="h-5 w-24" /><Skeleton class="h-8 w-32" />
                <Skeleton class="h-11 w-full" />
                <Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-4/5" /><Skeleton
                  class="h-4 w-3/5"
                />
              </div>
            {/each}
          </div>
        </div>
      {:else if plansSection.current.status === 'error'}
        <ErrorState
          level={3}
          title="Couldn’t load the plans"
          message={plansSection.current.error.message}
          onRetry={() => catalog.refetch()}
          retrying={catalog.isFetching}
          class="items-start text-left"
        />
      {:else if plansSection.current.status === 'empty'}
        <p class="text-sm text-muted-foreground">
          No plans are on sale right now. Email <a
            class="font-medium text-primary underline-offset-4 hover:underline"
            href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
          > to change this business’s plan.
        </p>
      {:else if catalog.data}
        <PlanCards
          plans={catalog.data.plans}
          billing={b}
          businessType={ws.type}
          usage={usage.data ?? null}
          catalog={catalog.data}
          {busySlug}
          supportEmail={env.PUBLIC_SUPPORT_EMAIL}
          onChoose={choose}
          {suggestedSlug}
        />
      {/if}
    </section>

    {@render invoicesBlock(b.hasBillingAccount)}

    <section
      aria-labelledby="billing-details"
      class="mt-12 flex scroll-mt-6 flex-col gap-5 border-t pt-8"
    >
      {@render sectionHead(
        'billing-details',
        'Billing details',
        'Who the tax invoice is made out to. With a GSTIN you can claim the GST as input credit. Changes apply to future invoices.',
      )}
      <BillingDetailsForm
        client={ws.client}
        businessId={ws.businessId}
        readOnly={!ws.access.billingDetailsWrite}
      />
    </section>
  {/if}
</div>

{#if autopay}
  <AutopayCheckoutDialog
    bind:open={autopayOpen}
    gateway={autopay.gateway}
    session={autopay.session}
    businessName={ws.name}
    appName={env.PUBLIC_APP_NAME}
    gstRatePercent={catalog.data?.gstRatePercent ?? 18}
    onApproved={autopayApproved}
  />
{/if}

<ConfirmDialog
  bind:open={changeOpen}
  title={target?.kind === 'upgrade'
    ? `Upgrade to ${target?.plan.name ?? ''} now?`
    : `Switch to ${target?.plan.name ?? ''}${endDate ? ` from ${endDate}` : ''}?`}
  description={target?.kind === 'upgrade'
    ? `${target.plan.name} starts now. The difference for the rest of this period is charged to the saved payment method right away.`
    : `${b?.billedPlan.displayName ?? 'The current plan'} stays until ${endDate ?? 'the next billing date'}. From then this business is billed for ${target?.plan.name ?? ''}.`}
  confirmLabel={target?.kind === 'upgrade'
    ? `Upgrade to ${target?.plan.name ?? ''}`
    : `Switch to ${target?.plan.name ?? ''}`}
  busyLabel={target?.kind === 'upgrade' ? 'Upgrading…' : 'Scheduling…'}
  onConfirm={confirmChange}
>
  {#if target}
    {@const over = exceededLimits(target.plan, usage.data ?? null)}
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
  title="Cancel {b?.billedPlan.displayName ?? 'the plan'} for {ws.name}?"
  description={endDate
    ? `${ws.name} keeps ${b?.billedPlan.displayName} until ${endDate} and isn’t charged again.`
    : 'This business isn’t charged again.'}
  confirmLabel="Cancel at period end"
  busyLabel="Cancelling…"
  cancelLabel="Keep the plan"
  tone="destructive"
  onConfirm={confirmCancel}
>
  <div class="flex flex-col gap-3">
    <p>After that it moves to Free{freePlan ? ':' : '.'}</p>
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
    <p>Features Free doesn’t include become read-only for 7 days, then turn off.</p>
    {#if freePlan}
      {@const over = exceededLimits(freePlan, usage.data ?? null)}
      {#if over.length > 0}
        <p class="text-warning-soft-foreground">
          This business is over Free’s limits for {over
            .map((e) => METRIC_COPY[e.metric].label.toLowerCase())
            .join(' and ')}.
        </p>
      {/if}
    {/if}
  </div>
</ConfirmDialog>
