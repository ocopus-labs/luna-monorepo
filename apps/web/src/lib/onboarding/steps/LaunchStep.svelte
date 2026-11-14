<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import {
    TRIAL_INELIGIBLE_COPY,
    daysLeft,
    fetchApprovers,
    fetchBusinessBilling,
    fetchPaymentCredentials,
    fetchPinStatus,
    fetchTeamStats,
    managerPinCheck,
    fetchPlanCatalog,
    hoursReadiness,
    paymentsReadiness,
    serviceChargeReadiness,
    toPresentedError,
    type BusinessBilling,
    type ManagerPinCheck,
    type Readiness,
  } from '@ocopus/client-core';
  import { billingDate } from '$lib/billing/copy';
  import { Alert, Badge, Button, Skeleton } from '@ocopus/ui';
  import { tenantBase } from '$lib/tenant/paths';
  import { printsFssai, verticalOf } from '@ocopus/domain/browser';
  import { browserStaffClient } from '$lib/session/staff';
  import HoursSheet from '../HoursSheet.svelte';
  import SetOwnPinDialog from '$lib/team/SetOwnPinDialog.svelte';
  import PalettePicker from '../PalettePicker.svelte';
  import type { Wizard } from '../wizard.svelte';
  import { planIntentNote } from '../plan-intent';
  import { m } from '@ocopus/i18n/messages';
  import { readinessDetail, stepLabel } from '../labels';

  /**
   * Step 6 (PRD 02 §5.8, ONB-FR-27/-28/-31): what's done or skipped, what's
   * recommended next (state derived on render, never stored, never blocking)
   * and Launch.
   */
  interface Props {
    wizard: Wizard;
    canReadCredentials: boolean;
    canSaveHours: boolean;
    /** Owners choose the business palette here (ONB-FR-32). */
    canChoosePalette: boolean;
    launchError: string | null;
    /** The plan picked on the pricing page before sign-up, if any (MKT-BE-1). */
    planIntent?: string | null;
    onGoTo: (step: 'catalog' | 'tables' | 'payment') => void;
  }

  let {
    wizard,
    canReadCredentials,
    canSaveHours,
    canChoosePalette,
    launchError,
    planIntent = null,
    onGoTo,
  }: Props = $props();
  const business = $derived(wizard.business!);
  const base = $derived(tenantBase(business.type, business.slug));

  let payments = $state<Readiness | { status: 'loading' } | { status: 'error'; detail: string }>({
    status: 'loading',
  });
  let hoursOpen = $state(false);

  // ML-3: a warehouse sells nothing, so the selling checklist (gateway, hours,
  // service charge, till approvals, FSSAI on bills) isn't shown or read.
  const sells = $derived(!wizard.warehouse);

  async function readPayments() {
    if (!sells) return;
    if (!canReadCredentials) {
      payments = { status: 'unknown', detail: m.onboarding_rd_owner_gateway() };
      return;
    }
    payments = { status: 'loading' };
    try {
      payments = paymentsReadiness(
        await fetchPaymentCredentials(browserStaffClient(), business.id),
      );
    } catch (error) {
      payments = { status: 'error', detail: toPresentedError(error).message };
    }
  }
  $effect(() => {
    void readPayments();
  });

  // CQ-11 (R-5): once there are STAFF members, someone must be able to
  // approve their voids and discounts at the till. A read that fails just
  // leaves the row out (it's a reminder, never a block).
  let managerPin = $state<ManagerPinCheck | null>(null);
  let pinOpen = $state(false);
  async function readManagerPin() {
    if (!sells) return;
    const client = browserStaffClient();
    try {
      const stats = await fetchTeamStats(client, business.id);
      const staffCount = stats.byRole['staff'] ?? 0;
      if (staffCount === 0) {
        managerPin = null;
        return;
      }
      const [approvers, own] = await Promise.all([
        fetchApprovers(client, business.id),
        fetchPinStatus(client, business.id).catch(() => null),
      ]);
      managerPin = managerPinCheck({ staffCount, approvers, own });
    } catch {
      managerPin = null;
    }
  }
  $effect(() => {
    void readManagerPin();
  });

  // pa25: what plan the new business starts on, and why (platform-admin §3.5).
  let plan = $state<
    | { status: 'loading' }
    | { status: 'ready'; billing: BusinessBilling }
    | { status: 'error'; detail: string }
  >({ status: 'loading' });
  async function readPlan() {
    plan = { status: 'loading' };
    try {
      plan = {
        status: 'ready',
        billing: await fetchBusinessBilling(browserStaffClient(), business.id),
      };
    } catch (error) {
      plan = { status: 'error', detail: toPresentedError(error).message };
    }
  }
  $effect(() => {
    void readPlan();
  });
  const planLine = $derived.by(() => {
    if (plan.status !== 'ready') return null;
    const b = plan.billing;
    if (b.entitled === 'trial' && b.trialEndsAt) {
      const d = daysLeft(b.trialEndsAt);
      return {
        trial: true,
        title: m.onboarding_plan_trial_title({ plan: b.plan.displayName, count: d }),
        detail: m.onboarding_plan_trial_detail({ date: billingDate(b.trialEndsAt) }),
      };
    }
    if (b.entitled === 'free') {
      return {
        trial: false,
        title: m.onboarding_plan_free_title(),
        detail: b.trialIneligibleReason
          ? TRIAL_INELIGIBLE_COPY[b.trialIneligibleReason]
          : m.onboarding_plan_free_detail(),
      };
    }
    return {
      trial: false,
      title: m.onboarding_plan_starts_on({ plan: b.plan.displayName }),
      detail: m.onboarding_plan_manage(),
    };
  });

  // A paid plan picked on pricing that this business doesn't start on: point
  // the owner at it in billing (nothing is bought here; the trial is automatic).
  const intent = $derived(
    plan.status === 'ready' && plan.billing.canManage
      ? planIntentNote(planIntent, plan.billing.plan, `${base}/settings/billing`)
      : null,
  );
  let intentName = $state<string | null>(null);
  $effect(() => {
    const slug = intent?.slug;
    intentName = null;
    if (!slug) return;
    // The plan's display name when the catalog answers; its slug otherwise,
    // so the note never silently disappears. `live` drops a stale answer.
    const fallback = slug.charAt(0).toUpperCase() + slug.slice(1);
    let live = true;
    fetchPlanCatalog(browserStaffClient())
      .then((c) => {
        if (live) intentName = c.plans.find((p) => p.slug === slug)?.name ?? fallback;
      })
      .catch(() => {
        if (live) intentName = fallback;
      });
    return () => {
      live = false;
    };
  });

  const hours = $derived(hoursReadiness(business.businessHours));
  // Label + status on one line, the action under them on phones and beside them from `sm`.
  const rowClass =
    'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto_10.5rem] sm:items-center';
  const actionClass =
    'col-span-2 -my-1 inline-flex min-h-11 items-center gap-1 justify-self-start text-sm font-medium text-primary underline-offset-4 hover:underline sm:col-span-1 sm:justify-self-end';
  // A link with no state until the API returns `serviceCharge` (BE-05).
  const serviceCharge = $derived(serviceChargeReadiness(business.serviceCharge));
  // CQ-16: FSSAI order of 8 June 2021, on every food bill. A reminder, never a block.
  const fssaiNeeded = $derived(printsFssai(business.type));
  const fssaiSaved = $derived(business.fssaiNumber !== '');

  const optional = $derived(
    (['catalog', 'tables', 'payment'] as const)
      .filter((id) => wizard.visible.includes(id))
      .map((id) => {
        const step = wizard.steps.find((s) => s.id === id)!;
        const href =
          id === 'catalog'
            ? `${base}/menu/items`
            : id === 'tables'
              ? `${base}/tables/layout`
              : wizard.warehouse
                ? `${base}/settings/tax`
                : `${base}/settings/payments`;
        return {
          id,
          label: stepLabel(id, verticalOf(business.type), wizard.warehouse),
          state: step.state,
          summary: step.summary,
          href,
        };
      }),
  );
</script>

<div class="flex flex-col gap-10">
  {#if launchError}
    <Alert tone="destructive" title={m.onboarding_launch_failed_title()}>
      {m.onboarding_launch_failed_body({ reason: launchError })}
    </Alert>
  {/if}

  <section class="flex flex-col gap-3" aria-labelledby="review-plan">
    <h2 id="review-plan" class="text-base font-semibold text-foreground">
      {m.onboarding_your_plan()}
    </h2>
    <div class="flex items-start gap-3 border-y py-3" data-testid="launch-plan">
      {#if plan.status === 'loading'}
        <Skeleton class="size-5 shrink-0 rounded-full" />
        <div class="flex flex-1 flex-col gap-1.5">
          <Skeleton class="h-4 w-64 max-w-full" /><Skeleton class="h-3.5 w-48 max-w-full" />
        </div>
      {:else if plan.status === 'error'}
        <Icon name="warning" class="size-5 shrink-0 text-muted-foreground" />
        <p class="min-w-0 flex-1 text-sm text-muted-foreground">
          {m.onboarding_plan_load_failed({ reason: plan.detail })}
        </p>
        <Button variant="ghost" size="sm" onclick={readPlan}>{m.common_retry()}</Button>
      {:else if planLine}
        <Icon
          name={planLine.trial ? 'surprise' : 'info'}
          variant={planLine.trial ? 'duotone' : 'linear'}
          class="size-5 shrink-0 {planLine.trial ? 'text-primary' : 'text-muted-foreground'}"
        />
        <div class="flex min-w-0 flex-1 flex-col">
          <span class="text-sm font-medium text-foreground">{planLine.title}</span>
          <span class="text-sm text-muted-foreground">{planLine.detail}</span>
          {#if intent && intentName}
            <a
              href={intent.href}
              class="mt-1 inline-flex min-h-11 items-center gap-1 self-start text-sm font-medium text-primary underline-offset-4 hover:underline"
              data-testid="launch-plan-intent"
            >
              {m.onboarding_plan_intent({ plan: intentName })}
              <Icon name="arrow-up-right" class="size-4" />
            </a>
          {/if}
        </div>
      {/if}
    </div>
  </section>

  <section class="flex flex-col gap-3" aria-labelledby="review-setup">
    <h2 id="review-setup" class="text-base font-semibold text-foreground">
      {m.onboarding_your_setup()}
    </h2>
    <ul class="flex flex-col divide-y border-y">
      {#each optional as row (row.id)}
        <li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
          {#if row.state === 'done'}
            <Icon name="check-circle" class="size-5 shrink-0 text-success" />
          {:else if row.state === 'skipped'}
            <Icon name="minus-circle" class="size-5 shrink-0 text-muted-foreground" />
          {:else}
            <Icon name="pending" class="size-5 shrink-0 text-muted-foreground" />
          {/if}
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="text-sm font-medium text-foreground">{row.label}</span>
            <span class="text-sm text-muted-foreground">
              {row.state === 'done'
                ? (row.summary ?? m.onboarding_row_done())
                : row.state === 'skipped'
                  ? m.onboarding_row_skipped()
                  : m.onboarding_row_not_done()}
            </span>
          </div>
          {#if row.state === 'done'}
            <a
              href={row.href}
              class="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {m.onboarding_row_open()}
              <Icon name="arrow-up-right" class="size-4" />
            </a>
          {:else}
            <Button variant="outline" size="sm" onclick={() => onGoTo(row.id)}>
              {row.state === 'skipped' ? m.onboarding_row_do_now() : m.onboarding_row_finish()}
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
  </section>

  {#if sells}
    <section class="flex flex-col gap-3" aria-labelledby="review-next">
      <div class="flex flex-col gap-1">
        <h2 id="review-next" class="text-base font-semibold text-foreground">
          {m.onboarding_next_title()}
        </h2>
        <p class="text-sm text-muted-foreground">
          {m.onboarding_next_lead()}
        </p>
      </div>
      <ul class="flex flex-col divide-y border-y">
        <li class={rowClass}>
          <div class="flex min-w-0 flex-col">
            <span class="text-sm font-medium text-foreground">{m.onboarding_next_payments()}</span>
            {#if payments.status === 'loading'}
              <Skeleton class="mt-1 h-3.5 w-40" />
            {:else}
              <span class="text-sm text-muted-foreground">{readinessDetail(payments.detail)}</span>
            {/if}
          </div>
          <div class="justify-self-end">
            {#if payments.status === 'ready'}
              <Badge tone="success">{m.onboarding_ready()}</Badge>
            {:else if payments.status === 'attention'}
              <Badge tone="warning">{m.onboarding_needs_attention()}</Badge>
            {:else if payments.status === 'error'}
              <Button variant="ghost" size="sm" onclick={readPayments}>{m.common_retry()}</Button>
            {/if}
          </div>
          <a href="{base}/settings/payments/credentials" class={actionClass}>
            {m.onboarding_connect_gateway()}
            <Icon name="arrow-up-right" class="size-4" />
          </a>
        </li>
        <li class={rowClass}>
          <div class="flex min-w-0 flex-col">
            <span class="text-sm font-medium text-foreground">{m.onboarding_hours_title()}</span>
            <span class="text-sm text-muted-foreground">{readinessDetail(hours.detail)}</span>
          </div>
          <div class="justify-self-end">
            <Badge tone={hours.status === 'ready' ? 'success' : 'warning'}>
              {hours.status === 'ready' ? m.onboarding_ready() : m.onboarding_needs_attention()}
            </Badge>
          </div>
          {#if canSaveHours}
            <Button
              variant="outline"
              size="sm"
              class="col-span-2 justify-self-start sm:col-span-1 sm:justify-self-end"
              onclick={() => (hoursOpen = true)}
            >
              {hours.status === 'ready' ? m.onboarding_edit_hours() : m.onboarding_set_hours()}
            </Button>
          {/if}
        </li>
        <li class={rowClass}>
          <div class="flex min-w-0 flex-col">
            <span class="text-sm font-medium text-foreground">{m.onboarding_service_charge()}</span>
            <span class="text-sm text-muted-foreground"
              >{readinessDetail(serviceCharge.detail)}</span
            >
          </div>
          <div class="justify-self-end">
            {#if serviceCharge.status !== 'unknown'}
              <Badge tone={serviceCharge.status === 'ready' ? 'success' : 'warning'}>
                {serviceCharge.status === 'ready'
                  ? m.onboarding_ready()
                  : m.onboarding_needs_attention()}
              </Badge>
            {/if}
          </div>
          <a href="{base}/settings/tax" class={actionClass}>
            {m.onboarding_tax_charges()}
            <Icon name="arrow-up-right" class="size-4" />
          </a>
        </li>
        {#if managerPin}
          <li class={rowClass} data-testid="launch-manager-pin">
            <div class="flex min-w-0 flex-col">
              <span class="text-sm font-medium text-foreground"
                >{m.onboarding_manager_pin_title()}</span
              >
              <span class="text-sm text-muted-foreground">
                {managerPin.state === 'ready'
                  ? m.onboarding_manager_pin_ready()
                  : m.onboarding_manager_pin_missing()}
              </span>
            </div>
            <div class="justify-self-end">
              <Badge tone={managerPin.state === 'ready' ? 'success' : 'warning'}>
                {managerPin.state === 'ready'
                  ? m.onboarding_ready()
                  : m.onboarding_needs_attention()}
              </Badge>
            </div>
            {#if managerPin.state === 'missing' && managerPin.canSetOwn}
              <Button
                variant="outline"
                size="sm"
                class="col-span-2 justify-self-start sm:col-span-1 sm:justify-self-end"
                onclick={() => (pinOpen = true)}
              >
                {m.onboarding_manager_pin_action()}
              </Button>
            {:else if managerPin.state === 'missing'}
              <a href="{base}/team" class={actionClass}>
                {m.onboarding_manager_pin_team()}
                <Icon name="arrow-up-right" class="size-4" />
              </a>
            {/if}
          </li>
        {/if}
        {#if fssaiNeeded}
          <li class={rowClass} data-testid="launch-fssai">
            <div class="flex min-w-0 flex-col">
              <span class="text-sm font-medium text-foreground">{m.onboarding_fssai_title()}</span>
              <span class="text-sm text-muted-foreground">
                {fssaiSaved ? m.onboarding_fssai_saved() : m.onboarding_fssai_missing()}
              </span>
            </div>
            <div class="justify-self-end">
              <Badge tone={fssaiSaved ? 'success' : 'warning'}>
                {fssaiSaved ? m.onboarding_ready() : m.onboarding_needs_attention()}
              </Badge>
            </div>
            <a href="{base}/settings#identity" class={actionClass}>
              {m.onboarding_fssai_action()}
              <Icon name="arrow-up-right" class="size-4" />
            </a>
          </li>
        {/if}
      </ul>
    </section>
  {/if}

  {#if canChoosePalette}
    <section class="flex flex-col gap-3" aria-labelledby="review-look">
      <div class="flex flex-col gap-1">
        <h2 id="review-look" class="text-base font-semibold text-foreground">
          {m.onboarding_appearance()}
        </h2>
        <p class="text-sm text-muted-foreground">
          {m.onboarding_appearance_lead()}
        </p>
      </div>
      <PalettePicker {business} onSaved={(b) => (wizard.business = b)} />
    </section>
  {/if}
</div>

<HoursSheet bind:open={hoursOpen} {business} onSaved={(b) => (wizard.business = b)} />
<SetOwnPinDialog
  bind:open={pinOpen}
  client={browserStaffClient()}
  businessId={business.id}
  changing={false}
  onSaved={readManagerPin}
/>
