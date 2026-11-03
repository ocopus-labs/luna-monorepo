<script lang="ts">
  import {
    TIMELINE_KIND_LABELS,
    adminBillingAction,
    adminBillingActionsFor,
    adminConsoleKeys,
    fetchAdminPlans,
    adminKeys,
    adminRenewal,
    adminStatusView,
    fetchAdminSubscription,
    formatDateTime,
    sourceLabel,
    type AdminSubscriptionTimelineItem,
    type PolicyClient,
    UserInputError,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import { INDIAN_STATES } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    CopyButton,
    ErrorState,
    FactList,
    Field,
    Icon,
    Input,
    RadioGroup,
    Select,
    Sheet,
    Skeleton,
    Textarea,
    toast,
    type Fact,
  } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { billingDate, paise } from '$lib/billing/copy';
  import { timelineStatusWords } from './format';

  /**
   * pa07, the subscription drawer (phase A, read only; UI-4g): the facts
   * (plan, status, MRR, renews or ends, source) as the shared `FactList`,
   * the payment provider's subscription id as a copyable line, the billing
   * details with the GSTIN masked by the server, and the timeline newest
   * first (MRR movements, webhook events, payments, admin actions).
   *
   * Phase B actions (§4 step 15): cancel (at period end, or now), change
   * plan, extend trial, comp. Each goes through the owner's billing service
   * and the payment provider (Dodo), needs a reason, and lands on this
   * timeline.
   */
  interface Props {
    open: boolean;
    id: string | null;
    client: PolicyClient;
  }

  let { open = $bindable(false), id, client }: Props = $props();
  const queryClient = useQueryClient();

  const plans = createQuery(() => ({
    queryKey: adminConsoleKeys.plans(),
    queryFn: () => fetchAdminPlans(client),
    enabled: open,
  }));
  const paidPlanOptions = $derived(
    (plans.data ?? [])
      .filter((p) => p.status === 'active' && p.slug !== 'free')
      .map((p) => ({
        value: p.slug,
        label: `${p.displayName}${p.version > 1 ? ` (v${p.version})` : ''}${p.isPublic ? '' : ' · private'}`,
        product: !!p.dodoProductId,
      })),
  );

  type ActionKind = 'cancel' | 'change-plan' | 'extend-trial' | 'comp';
  let action = $state<ActionKind | null>(null);
  let actionOpen = $state(false);
  let reason = $state('');
  let cancelMode = $state<'period_end' | 'immediate'>('period_end');
  let planSlug = $state('');
  let trialDays = $state('7');
  let compUntil = $state('');

  function startAction(kind: ActionKind) {
    action = kind;
    reason = '';
    cancelMode = 'period_end';
    planSlug = '';
    trialDays = '7';
    compUntil = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    actionOpen = true;
  }

  async function runAction() {
    if (!id || !action) return;
    const why = reason.trim();
    if (why.length < 3) throw new UserInputError('Give a reason of at least 3 characters.');
    let done: string;
    switch (action) {
      case 'cancel': {
        await adminBillingAction(client, id, { kind: 'cancel', mode: cancelMode, reason: why });
        done =
          cancelMode === 'immediate'
            ? 'Canceled now: the business is on Free'
            : 'Set to cancel at the end of the period';
        break;
      }
      case 'change-plan': {
        if (!planSlug) throw new UserInputError('Choose a plan.');
        const r = await adminBillingAction(client, id, {
          kind: 'change-plan',
          planSlug,
          reason: why,
        });
        done =
          r.result === 'scheduled'
            ? 'Downgrade scheduled for the next billing date'
            : 'Plan change sent to the payment provider';
        break;
      }
      case 'extend-trial': {
        await adminBillingAction(client, id, {
          kind: 'extend-trial',
          days: Number(trialDays),
          reason: why,
        });
        done = 'Trial extended';
        break;
      }
      case 'comp': {
        if (!planSlug) throw new UserInputError('Choose a plan.');
        // End of the chosen day in IST.
        const until = new Date(`${compUntil}T23:59:59+05:30`).toISOString();
        await adminBillingAction(client, id, { kind: 'comp', planSlug, until, reason: why });
        done = 'Complimentary plan set';
        break;
      }
    }
    await queryClient.invalidateQueries({ queryKey: ['admin'] });
    toast.success(done);
  }

  const ACTION_COPY: Record<ActionKind, { title: string; confirm: string; description: string }> = {
    cancel: {
      title: 'Cancel this plan',
      confirm: 'Cancel plan',
      description:
        'At the end of the period is the owner’s own cancel: the plan runs until then. Cancelling now stops billing at the payment provider at once and moves the business to Free, with no refund or proration.',
    },
    'change-plan': {
      title: 'Change the plan',
      confirm: 'Change plan',
      description:
        'The same rules as the owner’s: an upgrade is charged now (prorated) and switches when the payment provider confirms; a downgrade waits for the next billing date.',
    },
    'extend-trial': {
      title: 'Extend the trial',
      confirm: 'Extend trial',
      description: 'Once per trial, up to 30 days in total. Nothing is charged.',
    },
    comp: {
      title: 'Give a complimentary plan',
      confirm: 'Set complimentary plan',
      description:
        'The business gets the plan free until the date, with no paid subscription. Then it moves to Free unless the owner subscribes.',
    },
  };

  const detail = createQuery(() => ({
    queryKey: adminKeys.subscription(id ?? ''),
    queryFn: () => fetchAdminSubscription(client, id!),
    enabled: open && !!id,
    staleTime: 0,
  }));
  const section = sectionState(
    () => detail,
    () => ({ isEmpty: () => false }),
  );

  /** "Dodo" is the payment provider: people read the source as "Paid". */
  const sourceWords = (source: string) => (source === 'dodo' ? 'Paid' : sourceLabel(source));
  const facts = $derived.by((): Fact[] => {
    const s = detail.data?.subscription;
    if (!s) return [];
    const status = adminStatusView(s);
    const renewal = adminRenewal(s);
    return [
      { id: 'plan', label: 'Plan', value: s.plan.displayName, sub: sourceWords(s.source) },
      {
        id: 'status',
        label: 'Status',
        value: status.label,
        tone:
          status.tone === 'destructive'
            ? 'destructive'
            : status.tone === 'warning'
              ? 'warning'
              : 'default',
      },
      { id: 'mrr', label: 'MRR', value: s.mrrPaise > 0 ? paise(s.mrrPaise, s.currency) : '—' },
      {
        id: 'renewal',
        label: renewal?.label ?? 'Renews or ends',
        value: renewal ? billingDate(renewal.at) : '—',
      },
    ];
  });

  const stateName = (code: string | null) =>
    code ? (INDIAN_STATES.find((s) => s.gstCode === code)?.name ?? code) : null;

  function amountLine(item: AdminSubscriptionTimelineItem, currency: string): string | null {
    if (
      item.kind === 'mrr' &&
      item.mrrBeforePaise !== undefined &&
      item.mrrAfterPaise !== undefined
    ) {
      return `${paise(item.mrrBeforePaise, currency)} → ${paise(item.mrrAfterPaise, currency)}`;
    }
    if (item.kind === 'payment' && item.amountPaise !== undefined) {
      const parts = [paise(item.amountPaise, currency)];
      if (item.taxPaise) parts.push(`incl. ${paise(item.taxPaise, currency)} GST`);
      if (item.refundedPaise) parts.push(`refunded ${paise(item.refundedPaise, currency)}`);
      return parts.join(' · ');
    }
    return null;
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="w-[min(34rem,100%-2rem)] gap-6 p-6">
    {#if section.current.status === 'loading'}
      <div class="flex flex-col gap-6" aria-busy="true" aria-label="Loading the subscription">
        <Sheet.Header class="pr-12">
          <Sheet.Title><Skeleton class="h-6 w-48" /></Sheet.Title>
          <Sheet.Description><Skeleton class="h-4 w-32" /></Sheet.Description>
        </Sheet.Header>
        <div class="grid grid-cols-2 gap-4 border-y py-4">
          {#each [0, 1, 2, 3] as i (i)}<div class="flex flex-col gap-1.5">
              <Skeleton class="h-3 w-16" /><Skeleton class="h-5 w-24" />
            </div>{/each}
        </div>
        {#each [0, 1, 2] as i (i)}<Skeleton class="h-10 w-full" />{/each}
      </div>
    {:else if section.current.status === 'error'}
      <Sheet.Header class="pr-12">
        <Sheet.Title>Subscription</Sheet.Title>
      </Sheet.Header>
      <ErrorState
        level={3}
        title="Couldn’t load this subscription"
        message={section.current.error.message}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
        class="items-start text-left"
      />
    {:else if detail.data}
      {@const s = detail.data.subscription}
      <Sheet.Header class="pr-12">
        <Sheet.Title>{s.businessName ?? 'No business yet'}</Sheet.Title>
        <Sheet.Description>
          {s.payerEmailMasked ? `Paid by ${s.payerEmailMasked}` : 'The payer has no email on file'} ·
          <a
            href="/admin/users/{s.payerId}"
            class="inline-flex min-h-10 items-center font-medium text-foreground hover:underline"
            >Open payer</a
          >
        </Sheet.Description>
        {#if s.needsBusiness}<Badge tone="warning" class="mt-1 self-start">Needs a business</Badge
          >{/if}
      </Sheet.Header>

      <FactList label="Subscription" {facts} />
      {#if s.dodoSubscriptionId}
        <p class="-mt-3 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <span class="shrink-0">Payment provider id</span>
          <span class="min-w-0 truncate font-mono">{s.dodoSubscriptionId}</span>
          <CopyButton
            value={s.dodoSubscriptionId}
            variant="ghost"
            aria-label="Copy the payment provider id"
          />
        </p>
      {/if}

      {@const can = adminBillingActionsFor(s)}
      {#if can.cancel || can.changePlan || can.extendTrial || can.comp}
        <section aria-labelledby="drawer-actions" class="flex flex-col gap-2">
          <h3 id="drawer-actions" class="text-sm font-semibold text-foreground">Actions</h3>
          <div class="flex flex-wrap gap-2">
            {#if can.changePlan}<Button
                size="sm"
                variant="outline"
                onclick={() => startAction('change-plan')}
                ><Icon name="repeat" size={16} /> Change plan</Button
              >{/if}
            {#if can.extendTrial}<Button
                size="sm"
                variant="outline"
                onclick={() => startAction('extend-trial')}
                ><Icon name="time" size={16} /> Extend trial</Button
              >{/if}
            {#if can.comp}<Button size="sm" variant="outline" onclick={() => startAction('comp')}
                ><Icon name="favourite" size={16} /> Complimentary plan</Button
              >{/if}
            {#if can.cancel}<Button
                size="sm"
                variant="destructive-ghost"
                onclick={() => startAction('cancel')}
                ><Icon name="x-circle" size={16} /> Cancel plan</Button
              >{/if}
          </div>
        </section>
      {/if}

      <section aria-labelledby="drawer-billing" class="flex flex-col gap-2">
        <h3 id="drawer-billing" class="text-sm font-semibold text-foreground">Billing details</h3>
        <dl class="flex flex-col divide-y border-y text-sm">
          {#each [['Legal name', s.billingDetails.legalName], ['GSTIN', s.billingDetails.gstinMasked], ['State', stateName(s.billingDetails.stateCode)], ['Pincode', s.billingDetails.pincode]] as [label, value] (label)}
            <div class="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 py-2.5">
              <dt class="text-muted-foreground">{label}</dt>
              <dd class={value ? 'font-medium' : 'text-muted-foreground'}>{value ?? 'Not set'}</dd>
            </div>
          {/each}
        </dl>
      </section>

      <section aria-labelledby="drawer-timeline" class="flex flex-col gap-2">
        <h3 id="drawer-timeline" class="text-sm font-semibold text-foreground">Timeline</h3>
        {#if detail.data.timeline.length === 0}
          <p class="text-sm text-muted-foreground">
            Nothing has happened on this subscription yet.
          </p>
        {:else}
          <ol class="flex flex-col divide-y border-y" aria-label="Timeline, newest first">
            {#each detail.data.timeline as item (item.id)}
              {@const amount = amountLine(item, s.currency)}
              <li class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 py-3">
                <span class="pt-0.5"
                  ><Badge tone={item.error ? 'destructive' : 'neutral'}
                    >{TIMELINE_KIND_LABELS[item.kind]}</Badge
                  ></span
                >
                <div class="flex min-w-0 flex-col gap-0.5">
                  <span class="text-sm font-medium break-words text-foreground">{item.label}</span>
                  {#if amount}<span class="text-sm text-foreground tabular-nums">{amount}</span
                    >{/if}
                  {#if item.reason}<span class="text-sm text-muted-foreground"
                      >Reason: {item.reason}</span
                    >{/if}
                  {#if item.error}<span class="text-sm text-destructive">{item.error}</span>{/if}
                  <time class="text-xs text-muted-foreground tabular-nums" datetime={item.at}
                    >{formatDateTime(item.at)}{item.status
                      ? ` · ${timelineStatusWords(item.status)}`
                      : ''}</time
                  >
                </div>
              </li>
            {/each}
          </ol>
        {/if}
      </section>
    {/if}
  </Sheet.Content>
</Sheet.Root>

{#if action}
  {@const copy = ACTION_COPY[action]}
  {@const paid = !!detail.data?.subscription.dodoSubscriptionId}
  <ConfirmDialog
    bind:open={actionOpen}
    title={copy.title}
    description={copy.description}
    confirmLabel={copy.confirm}
    tone={action === 'cancel' ? 'destructive' : 'primary'}
    onConfirm={runAction}
  >
    <div class="flex flex-col gap-4">
      {#if action === 'cancel'}
        <Field.Root>
          <Field.Label>When</Field.Label>
          <RadioGroup
            aria-label="When"
            value={cancelMode}
            onValueChange={(v) => (cancelMode = v === 'immediate' ? 'immediate' : 'period_end')}
            options={paid
              ? [
                  {
                    value: 'period_end',
                    label: 'At the end of the period',
                    description: 'The plan keeps working until it ends.',
                  },
                  {
                    value: 'immediate',
                    label: 'Now',
                    description:
                      'The payment provider stops billing now; the business moves to Free. No refund.',
                  },
                ]
              : [
                  {
                    value: 'immediate',
                    label: 'Now',
                    description:
                      'The complimentary plan or trial ends now; the business moves to Free.',
                  },
                ]}
          />
        </Field.Root>
      {:else if action === 'change-plan' || action === 'comp'}
        <Field.Root required>
          <Field.Label>Plan</Field.Label>
          <Select
            placeholder="Choose a plan"
            options={paidPlanOptions.filter((p) => action === 'comp' || p.product)}
            value={planSlug}
            onValueChange={(v) => (planSlug = v)}
          />
          {#if action === 'change-plan'}<Field.Description
              >Private plans and new versions are listed too, to move subscribers onto them.</Field.Description
            >{/if}
        </Field.Root>
        {#if action === 'comp'}
          <Field.Root required class="max-w-56">
            <Field.Label>Free until</Field.Label>
            <Input type="date" bind:value={compUntil} />
            <Field.Description>At most a year from today.</Field.Description>
          </Field.Root>
        {/if}
      {:else if action === 'extend-trial'}
        <Field.Root class="max-w-48">
          <Field.Label>Extend by</Field.Label>
          <Select
            options={[1, 3, 7, 14, 16].map((d) => ({
              value: String(d),
              label: `${d} ${d === 1 ? 'day' : 'days'}`,
            }))}
            value={trialDays}
            onValueChange={(v) => (trialDays = v)}
          />
        </Field.Root>
      {/if}
      <Field.Root required>
        <Field.Label>Reason</Field.Label>
        <Textarea
          bind:value={reason}
          rows={2}
          maxlength={500}
          placeholder="Goes on the audit log"
        />
      </Field.Root>
    </div>
  </ConfirmDialog>
{/if}
