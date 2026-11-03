<script lang="ts">
  import {
    PLAN_LIMIT_KEYS,
    USAGE_METRICS,
    USAGE_METRIC_LIMIT,
    exceededLimits,
    isFreePlan,
    yearlySavingMonths,
    type BillingInterval,
    type BusinessBilling,
    type BusinessPlanAction,
    type BusinessUsageView,
    type Plan,
    type PlanLimit,
    type UsageMetric,
  } from '@ocopus/client-core';
  import { Badge, Button, Icon, SegmentedControl } from '@ocopus/ui';
  import { METRIC_COPY, assistantAllowanceLine, count, priceView } from './copy';
  import { planBlurb, tierFeatures } from './plan-features';
  import { planChoice, plansNotice, type GstFlags } from './summary';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Plan comparison for one business (PRD 18 BIL-FR-17, platform-admin §4,
   * plans v2): one card per plan (each a discrete, selectable choice), this
   * business's plan marked, and a contact-sales plan (Enterprise) as one wide
   * row under the ladder. The Monthly/Yearly switch only changes how prices
   * read; checkout is monthly while yearly billing is closed, so no interval
   * starts a yearly checkout. A paid plan nobody can buy yet says "Upgrades
   * open soon" instead of a button. What a choice does is `planChoice`.
   */
  interface Props {
    plans: readonly Plan[];
    billing: BusinessBilling;
    usage: BusinessUsageView | null;
    catalog?: GstFlags;
    businessType?: string;
    busySlug: string | null;
    supportEmail: string;
    onChoose: (plan: Plan, action: BusinessPlanAction) => void;
    /** A plan picked before sign-up (`?plan=`, MKT-BE-1), marked "Your pick". */
    suggestedSlug?: string | null;
  }

  let {
    plans,
    billing,
    usage,
    catalog = null,
    businessType = 'restaurant',
    busySlug,
    supportEmail,
    onChoose,
    suggestedSlug = null,
  }: Props = $props();

  let interval = $state<BillingInterval>('yearly');

  const METRIC_FOR: Record<string, UsageMetric> = Object.fromEntries(
    USAGE_METRICS.map((metric) => [USAGE_METRIC_LIMIT[metric], metric]),
  );
  const ladder = $derived(plans.filter((p) => !p.contactSales));
  const custom = $derived(plans.filter((p) => p.contactSales));
  /** "2 months free", only when every yearly list price saves the same whole months. */
  const saving = $derived.by(() => {
    const months = plans
      .filter((p) => !isFreePlan(p) && !p.contactSales && p.listPriceYearly)
      .map((p) => yearlySavingMonths(p.priceMonthly, p.listPriceYearly));
    const first = months[0];
    return first && months.every((n) => n === first) ? first : null;
  });
  const notice = $derived(plansNotice(plans, billing, interval));

  function limitLine(limit: PlanLimit, metric: UsageMetric): string {
    if (limit.kind === 'not-included')
      return m.billing_limit_not_included({ metric: METRIC_COPY[metric].label });
    return METRIC_COPY[metric].limit(limit.kind === 'unlimited' ? null : limit.max);
  }

  /** Pro's assistant allowance: "1,000 assistant messages a month". */
  const assistantLine = assistantAllowanceLine;
  function trialLine(plan: Plan): string | null {
    return plan.aiTrialMessages.kind === 'limited'
      ? m.billing_trial_messages({ count: count(plan.aiTrialMessages.max) })
      : null;
  }
</script>

{#snippet check(text: string, muted = false)}
  <li class="flex items-start gap-2 {muted ? 'text-muted-foreground' : 'text-foreground'}">
    <Icon
      name={muted ? 'minus-circle' : 'check-circle'}
      size={16}
      class="mt-0.5 shrink-0 {muted ? '' : 'text-primary'}"
    />
    <span>{text}</span>
  </li>
{/snippet}

{#snippet action(plan: Plan, choice: ReturnType<typeof planChoice>)}
  {@const a = choice.action}
  <div class="flex flex-col gap-2">
    {#if a.kind === 'current'}
      <p class="flex min-h-11 items-center text-sm text-muted-foreground">{choice.note}</p>
    {:else if a.kind === 'scheduled'}
      <p class="flex min-h-11 items-start gap-2 text-sm text-foreground">
        <Icon name="date" size={16} class="mt-0.5 shrink-0 text-muted-foreground" />
        {choice.note}
      </p>
    {:else if a.kind === 'soon'}
      <p class="flex min-h-11 items-center gap-2 text-sm font-medium text-muted-foreground">
        <Icon name="time" size={16} class="shrink-0" />
        {choice.label}
      </p>
      {#if choice.note}<p class="text-xs leading-5 text-muted-foreground">{choice.note}</p>{/if}
    {:else if a.kind === 'blocked'}
      <Button variant="outline" disabled block>{choice.label}</Button>
      <p class="text-xs leading-5 text-muted-foreground">{choice.note}</p>
    {:else if a.kind === 'contact'}
      <Button
        variant="outline"
        block
        href="mailto:{supportEmail}?subject={encodeURIComponent(
          m.billing_plan_subject({ plan: plan.name }),
        )}"
      >
        {m.billing_talk_to_us()}
        <Icon name="arrow-up-right" size={16} />
      </Button>
      {#if choice.note}<p class="text-xs leading-5 text-muted-foreground">{choice.note}</p>{/if}
    {:else}
      <Button
        block
        variant={a.kind === 'cancel' ||
        a.kind === 'downgrade' ||
        (suggestedSlug !== null && suggestedSlug !== plan.slug)
          ? 'outline'
          : 'primary'}
        loading={busySlug === plan.slug}
        disabled={busySlug !== null && busySlug !== plan.slug}
        onclick={() => onChoose(plan, a)}
      >
        {choice.label}
      </Button>
      {#if interval === 'yearly' && a.kind !== 'cancel'}
        <p class="text-xs leading-5 text-muted-foreground">{m.billing_billed_monthly_now()}</p>
      {/if}
      {#if choice.note}<p class="text-xs leading-5 text-muted-foreground">{choice.note}</p>{/if}
    {/if}
  </div>
{/snippet}

<div class="@container flex flex-col gap-5">
  <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <SegmentedControl
      aria-label={m.billing_show_prices()}
      value={interval}
      options={[
        {
          value: 'yearly',
          label: saving ? m.billing_yearly_free({ months: saving }) : m.billing_yearly(),
        },
        { value: 'monthly', label: m.billing_monthly() },
      ]}
      onValueChange={(v) => (interval = v === 'monthly' ? 'monthly' : 'yearly')}
    />
    <p class="text-sm text-muted-foreground">
      {catalog?.pricesTaxExclusive
        ? m.billing_per_business_gst({ rate: catalog.gstRatePercent })
        : m.billing_per_business()}
    </p>
  </div>

  {#if notice}
    <p
      class="flex max-w-prose items-start gap-2 text-sm leading-6 text-pretty text-muted-foreground"
    >
      <Icon name="info" size={16} class="mt-1 shrink-0" />
      {notice}
    </p>
  {/if}

  <ul class="grid gap-3 @xl:grid-cols-2 @[60rem]:grid-cols-4" aria-label={m.billing_plans()}>
    {#each ladder as plan (plan.id || plan.slug)}
      {@const choice = planChoice(billing, plan, plans)}
      {@const exceeded = choice.action.kind === 'current' ? [] : exceededLimits(plan, usage)}
      {@const current = choice.marked}
      {@const price = priceView(plan, interval, catalog)}
      {@const adds = tierFeatures(plan.tier, businessType)}
      {@const assistant = assistantLine(plan)}
      <li
        class="row-span-4 grid grid-rows-subgrid gap-y-5 rounded-xl border p-5 {current
          ? 'border-primary/50 bg-accent/40 ring-1 ring-primary/30'
          : 'bg-card'}"
        aria-current={current ? 'true' : undefined}
        aria-labelledby="plan-{plan.slug}"
        data-plan={plan.slug}
      >
        <div class="flex flex-col gap-1">
          <div class="flex min-h-7 items-center justify-between gap-3">
            <h3 id="plan-{plan.slug}" class="text-lg font-semibold tracking-tight text-foreground">
              {plan.name}
            </h3>
            {#if choice.badge}<Badge tone="primary">{choice.badge}</Badge>
            {:else if suggestedSlug === plan.slug}<Badge>{m.billing_your_pick()}</Badge>{/if}
          </div>
          {#if planBlurb(plan, businessType)}
            <p class="text-sm leading-6 text-pretty text-muted-foreground">
              {planBlurb(plan, businessType)}
            </p>
          {/if}
        </div>

        <div class="flex flex-col gap-1 tabular-nums">
          <p class="flex flex-wrap items-baseline gap-x-1">
            <span
              class="text-[1.875rem] leading-none font-semibold tracking-[-0.03em] text-foreground"
              >{price.amount}</span
            >
            {#if price.perMonth}<span class="text-sm text-muted-foreground"
                ><span aria-hidden="true">{m.billing_per_mo()}</span><span class="sr-only"
                  >{m.billing_a_month()}</span
                ></span
              >{/if}
          </p>
          <p class="text-xs leading-5 text-muted-foreground">{price.detail}</p>
          {#if price.gst}<p class="text-xs leading-5 text-muted-foreground">{price.gst}</p>{/if}
        </div>

        {@render action(plan, choice)}

        <div class="flex flex-col gap-4 border-t pt-5 text-sm">
          <ul class="flex flex-col gap-2" aria-label={m.billing_plan_limits({ plan: plan.name })}>
            {#each PLAN_LIMIT_KEYS as key (key)}
              {@const metric = METRIC_FOR[key]!}
              {@const limit = plan.limits[key]}
              <li
                class="flex items-start justify-between gap-3 {limit.kind === 'not-included'
                  ? 'text-muted-foreground'
                  : 'text-foreground'}"
              >
                <span class="flex items-start gap-2">
                  <Icon
                    name={limit.kind === 'not-included' ? 'minus-circle' : 'check-circle'}
                    size={16}
                    class="mt-0.5 shrink-0 {limit.kind === 'not-included' ? '' : 'text-primary'}"
                  />
                  {limitLine(limit, metric)}
                </span>
                {#if usage && limit.kind !== 'not-included'}
                  <span class="shrink-0 text-xs text-muted-foreground tabular-nums"
                    >{m.billing_used_now({ count: count(usage.meters[metric].used) })}</span
                  >
                {/if}
              </li>
            {/each}
            {#if assistant}
              <li class="flex items-start gap-2 text-foreground">
                <Icon name="assistant" size={16} class="mt-0.5 shrink-0 text-primary" />
                <span
                  >{assistant}{#if trialLine(plan)}<span class="block text-xs text-muted-foreground"
                      >{trialLine(plan)}</span
                    >{/if}</span
                >
              </li>
            {/if}
          </ul>
          <div class="flex flex-col gap-2">
            {#if adds.lead}<p class="text-xs font-medium text-muted-foreground">{adds.lead}</p>{/if}
            <ul
              class="flex flex-col gap-2"
              aria-label={m.billing_plan_features({ plan: plan.name })}
            >
              {#each adds.lines as line (line)}{@render check(line)}{/each}
            </ul>
          </div>
          {#if exceeded.length > 0}
            <div
              class="flex flex-col gap-1 rounded-lg bg-warning-soft px-3 py-2.5 text-sm text-warning-soft-foreground"
              role="note"
            >
              {#each exceeded as e (e.metric)}
                <p class="flex gap-2">
                  <Icon name="warning" size={16} class="mt-0.5 shrink-0" />
                  <span
                    >{METRIC_COPY[e.metric].exceeded(
                      e.used,
                      e.limit.kind === 'limited' ? e.limit.max : 0,
                    )}</span
                  >
                </p>
              {/each}
            </div>
          {/if}
        </div>
      </li>
    {/each}

    {#each custom as plan (plan.id || plan.slug)}
      {@const choice = planChoice(billing, plan, plans)}
      {@const adds = tierFeatures(plan.tier, businessType)}
      <li
        class="col-span-full grid gap-5 rounded-xl border p-5 @2xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_minmax(0,13rem)] @2xl:items-center @2xl:gap-8 {choice.marked
          ? 'border-primary/50 bg-accent/40 ring-1 ring-primary/30'
          : 'bg-card'}"
        aria-current={choice.marked ? 'true' : undefined}
        aria-labelledby="plan-{plan.slug}"
        data-plan={plan.slug}
      >
        <div class="flex flex-col gap-1">
          <div class="flex items-center gap-3">
            <h3 id="plan-{plan.slug}" class="text-lg font-semibold tracking-tight text-foreground">
              {plan.name}
            </h3>
            {#if choice.badge}<Badge tone="primary">{choice.badge}</Badge>{/if}
          </div>
          {#if planBlurb(plan, businessType)}
            <p class="text-sm leading-6 text-pretty text-muted-foreground">
              {planBlurb(plan, businessType)}
            </p>
          {/if}
          {#if plan.fromPrice}
            {@const price = priceView(plan, interval, catalog)}
            <div class="mt-3 flex flex-col gap-1 tabular-nums" data-plan-from>
              <p class="flex flex-wrap items-baseline gap-x-1">
                <span class="text-2xl leading-none font-semibold tracking-[-0.03em] text-foreground"
                  >{price.amount}</span
                >
                <span class="text-sm text-muted-foreground"
                  ><span aria-hidden="true">{m.billing_per_mo_per_outlet()}</span><span
                    class="sr-only">{m.billing_a_month_per_outlet()}</span
                  ></span
                >
              </p>
              <p class="text-xs leading-5 text-muted-foreground">{price.detail}</p>
              {#if price.gst}<p class="text-xs leading-5 text-muted-foreground">{price.gst}</p>{/if}
            </div>
          {/if}
        </div>
        <div class="flex flex-col gap-2 text-sm">
          {#if adds.lead}<p class="text-xs font-medium text-muted-foreground">{adds.lead}</p>{/if}
          <ul
            class="grid gap-x-6 gap-y-2 @lg:grid-cols-2"
            aria-label={m.billing_plan_features({ plan: plan.name })}
          >
            {#each adds.lines as line (line)}{@render check(line)}{/each}
            {#if assistantLine(plan)}{@render check(assistantLine(plan)!)}{/if}
          </ul>
        </div>
        {@render action(plan, choice)}
      </li>
    {/each}
  </ul>
</div>
