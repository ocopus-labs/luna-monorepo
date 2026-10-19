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
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';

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
      ? (plans.find((p) => p.slug === autopayCheckout.planSlug)?.name ??
          m.billing_page_the_plan_cap())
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
    toast.success(m.billing_page_switching({ plan: t.plan.name }), {
      description: result.effectiveAt
        ? m.billing_page_switching_from({ date: billingDate(result.effectiveAt) })
        : m.billing_choice_from_next(),
    });
  }

  async function confirmCancel() {
    await cancelBusinessPlan(ws.client, ws.businessId);
    await refresh();
    toast.success(m.billing_page_cancel_scheduled(), {
      description: endDate ? m.billing_page_keeps_until({ date: endDate }) : undefined,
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
        flag === 'resume'
          ? m.billing_page_renews()
          : m.billing_page_staying_on({ plan: b?.billedPlan.displayName ?? '' }),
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

  /** "team and bills this month", joined in the UI language. */
  function andList(words: readonly string[]): string {
    let out = words[0] ?? '';
    for (const word of words.slice(1)) out = m.billing_page_and({ first: out, second: word });
    return out;
  }

  const raised = 'bg-accent-panel-raised text-foreground shadow-xs hover:bg-accent-panel-raised/90';
  const onPanel =
    'text-accent-panel-foreground hover:bg-accent-panel-foreground/10 hover:text-accent-panel-foreground';
</script>

<svelte:head
  ><title>{m.billing_page_title()} · {ws.name} · {env.PUBLIC_APP_NAME}</title></svelte:head
>

{#snippet sectionHead(id: string, title: string, description: string)}
  <div class="flex flex-col gap-1">
    <h2 {id} class="scroll-mt-6 text-base font-semibold text-foreground">{title}</h2>
    <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">{description}</p>
  </div>
{/snippet}

{#snippet usageBlock(readOnly: boolean)}
  <section aria-labelledby="usage" class="mt-12 flex flex-col gap-5 border-t pt-8">
    {@render sectionHead(
      'usage',
      m.billing_page_usage(),
      m.billing_page_usage_desc({ name: ws.name }),
    )}
    {#if usageSection.current.status === 'loading'}
      <ul
        class="flex flex-col divide-y border-y"
        aria-busy="true"
        aria-label={m.billing_page_usage_loading()}
      >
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
        title={m.billing_page_usage_error()}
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
    {@render sectionHead('invoices', m.billing_inv_invoices(), m.billing_page_invoices_desc())}
    <InvoiceList client={ws.client} businessId={ws.businessId} />
    {#if portal}
      <div class="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
        <p class="text-sm text-muted-foreground">
          {m.billing_page_portal_desc()}
        </p>
        <Button variant="outline" loading={openingPortal} onclick={openPortal}>
          {m.billing_page_open_portal()}
          <Icon name="arrow-up-right" size={16} />
        </Button>
      </div>
    {/if}
  </section>
{/snippet}

<div class="flex flex-col">
  <PageHeader title={m.billing_page_title()} lead={m.billing_page_lead()} />

  <div class="flex flex-col gap-4">
    {#if actionError}
      <Alert tone="destructive">{actionError}</Alert>
    {/if}

    {#if billingSection.current.status === 'loading'}
      <div
        class="flex flex-col gap-6 rounded-2xl bg-accent-panel p-6 sm:p-8"
        aria-busy="true"
        aria-label={m.billing_page_plan_loading()}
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
        title={m.billing_page_plan_error()}
        message={billingSection.current.error.message}
        onRetry={() => billing.refetch()}
        retrying={billing.isFetching}
      />
    {:else if b}
      {@const current = b}
      {#if current.status === 'past_due' && owner}
        <Alert tone="destructive" title={m.billing_page_past_due_title()}>
          {current.pastDueEndsAt
            ? m.billing_page_past_due_until({
                plan: current.billedPlan.displayName,
                date: billingDate(current.pastDueEndsAt),
              })
            : m.billing_page_past_due({ plan: current.billedPlan.displayName })}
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
              {m.billing_page_ask_owner({ owner: current.ownerName || m.billing_page_the_owner() })}
            </p>
          {:else if current.status === 'past_due' && current.gateway !== 'razorpay'}
            <Button class={raised} loading={openingPortal} onclick={openPortal}>
              {m.billing_page_update_payment()}
              <Icon name="arrow-up-right" size={16} />
            </Button>
          {:else if current.status === 'on_hold'}
            <Button class={raised} href="#plans">{m.billing_page_choose_plan()}</Button>
            {#if current.hasBillingAccount}
              <Button variant="ghost" class={onPanel} loading={openingPortal} onclick={openPortal}
                >{m.billing_page_update_payment()}</Button
              >
            {/if}
          {:else if current.cancelAtPeriodEnd && current.hasPaidSubscription && current.gateway !== 'razorpay'}
            <Button class={raised} loading={resuming} onclick={() => run('resume')}>
              <Icon name="undo" size={16} />
              {m.billing_keep_plan({ plan: current.billedPlan.displayName })}
            </Button>
            <p class="self-center text-sm text-accent-panel-foreground/80">
              {endDate
                ? m.billing_page_moves_free_on({ date: endDate })
                : m.billing_page_moves_free()}
            </p>
          {:else if current.pendingPlan}
            <Button class={raised} loading={keeping} onclick={() => run('keep')}>
              <Icon name="undo" size={16} />
              {m.billing_keep_plan({ plan: current.billedPlan.displayName })}
            </Button>
            <Button variant="ghost" class={onPanel} href="#plans">{m.billing_page_compare()}</Button
            >
          {:else if autopayCheckout?.state === 'authorized'}
            <Button class={raised} href="#plans">{m.billing_page_compare()}</Button>
          {:else if (current.entitled === 'trial' || current.entitled === 'comp') && onSale}
            <Button class={raised} href="#plans">{m.billing_page_choose_plan()}</Button>
          {:else if current.entitled === 'trial' || current.entitled === 'comp'}
            <Button class={raised} href="#plans">{m.billing_page_compare()}</Button>
          {:else if !current.hasPaidSubscription}
            <Button class={raised} href="#plans">{m.billing_page_compare()}</Button>
          {:else if current.gateway === 'razorpay'}
            <Button class={raised} href="#plans">{m.billing_page_compare()}</Button>
          {:else}
            <Button class={raised} href="#plans">{m.billing_page_change_plan()}</Button>
            <Button variant="ghost" class={onPanel} onclick={() => (cancelOpen = true)}
              >{m.billing_page_cancel_plan()}</Button
            >
          {/if}
        {/snippet}
      </PlanSummary>
      {#if autopayCheckout?.state === 'authorized'}
        <Alert tone="success" title={m.billing_page_autopay_approved()}>
          {autopayCheckout.firstChargeAt
            ? m.billing_page_autopay_starts_on({
                plan: approvedPlanName ?? '',
                date: billingDate(autopayCheckout.firstChargeAt),
              })
            : m.billing_page_autopay_starts({ plan: approvedPlanName ?? '' })}
          {#if env.PUBLIC_SUPPORT_EMAIL}<RichText
              text={m.billing_page_autopay_cancel_email({ email: slot('email') })}
              >{#snippet part()}<a
                  class="font-medium text-primary underline-offset-4 hover:underline"
                  href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
                >{/snippet}</RichText
            >{:else}{m.billing_page_autopay_cancel()}{/if}
        </Alert>
      {:else if current.gateway === 'razorpay' && owner && current.hasPaidSubscription && !current.cancelAtPeriodEnd}
        <p class="flex items-start gap-2 text-sm text-muted-foreground">
          <Icon name="mail" size={16} class="mt-0.5 shrink-0" />
          <span>
            {#if env.PUBLIC_SUPPORT_EMAIL}<RichText
                text={m.billing_page_rzp_change_email({ email: slot('email') })}
                >{#snippet part()}<a
                    class="font-medium text-primary underline-offset-4 hover:underline"
                    href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
                  >{/snippet}</RichText
              >{:else}{m.billing_page_rzp_change()}{/if}
          </span>
        </p>
      {/if}
      {#if pendingTarget && owner && autopayCheckout?.state !== 'authorized'}
        <Alert tone="info" title={m.billing_page_confirming_title()}>
          {m.billing_page_confirming_body()}
          {#snippet actions()}
            <Button size="sm" variant="outline" href={resultUrl(pendingTarget!, 'billing')}
              >{m.billing_page_check_status()}</Button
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
        m.billing_plans(),
        onSale && b.gateway !== 'razorpay' && !b.hasPaidSubscription
          ? m.billing_page_plans_desc_autopay()
          : onSale && b.gateway === 'dodo'
            ? m.billing_page_plans_desc_dodo()
            : m.billing_page_plans_desc(),
      )}
      {#if plansSection.current.status === 'loading'}
        <div
          class="@container flex flex-col gap-5"
          aria-busy="true"
          aria-label={m.billing_page_plans_loading()}
        >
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
          title={m.billing_page_plans_error()}
          message={plansSection.current.error.message}
          onRetry={() => catalog.refetch()}
          retrying={catalog.isFetching}
          class="items-start text-left"
        />
      {:else if plansSection.current.status === 'empty'}
        <p class="text-sm text-muted-foreground">
          <RichText text={m.billing_page_no_plans({ email: slot('email') })}
            >{#snippet part()}<a
                class="font-medium text-primary underline-offset-4 hover:underline"
                href="mailto:{env.PUBLIC_SUPPORT_EMAIL}">{env.PUBLIC_SUPPORT_EMAIL}</a
              >{/snippet}</RichText
          >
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
        m.billing_page_details(),
        m.billing_page_details_desc(),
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
    ? m.billing_page_upgrade_now_title({ plan: target?.plan.name ?? '' })
    : endDate
      ? m.billing_page_switch_from_title({ plan: target?.plan.name ?? '', date: endDate })
      : m.billing_page_switch_title({ plan: target?.plan.name ?? '' })}
  description={target?.kind === 'upgrade'
    ? m.billing_page_upgrade_desc({ plan: target.plan.name })
    : m.billing_page_switch_desc({
        current: b?.billedPlan.displayName ?? m.billing_page_current_plan(),
        date: endDate ?? m.billing_page_next_billing_date(),
        plan: target?.plan.name ?? '',
      })}
  confirmLabel={target?.kind === 'upgrade'
    ? m.billing_upgrade_to({ plan: target?.plan.name ?? '' })
    : m.billing_switch_to({ plan: target?.plan.name ?? '' })}
  busyLabel={target?.kind === 'upgrade' ? m.billing_page_upgrading() : m.billing_page_scheduling()}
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
  title={m.billing_page_cancel_title({
    plan: b?.billedPlan.displayName ?? m.billing_page_the_plan(),
    business: ws.name,
  })}
  description={endDate
    ? m.billing_page_cancel_desc_until({
        business: ws.name,
        plan: b?.billedPlan.displayName ?? '',
        date: endDate,
      })
    : m.billing_page_cancel_desc()}
  confirmLabel={m.billing_page_cancel_confirm()}
  busyLabel={m.billing_page_cancelling()}
  cancelLabel={m.billing_page_keep_plan()}
  tone="destructive"
  onConfirm={confirmCancel}
>
  <div class="flex flex-col gap-3">
    <p>{freePlan ? m.billing_page_after_free_list() : m.billing_page_after_free()}</p>
    {#if freePlan}
      <ul class="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        {#each USAGE_METRICS as metric (metric)}
          {@const limit = freePlan.limits[USAGE_METRIC_LIMIT[metric]]}
          <li>
            {limit.kind === 'not-included'
              ? m.billing_limit_not_included({ metric: METRIC_COPY[metric].label })
              : METRIC_COPY[metric].limit(limit.kind === 'unlimited' ? null : limit.max)}
          </li>
        {/each}
      </ul>
    {/if}
    <p>{m.billing_page_read_only_7()}</p>
    {#if freePlan}
      {@const over = exceededLimits(freePlan, usage.data ?? null)}
      {#if over.length > 0}
        <p class="text-warning-soft-foreground">
          {m.billing_page_over_free({
            metrics: andList(over.map((e) => METRIC_COPY[e.metric].label.toLowerCase())),
          })}
        </p>
      {/if}
    {/if}
  </div>
</ConfirmDialog>
