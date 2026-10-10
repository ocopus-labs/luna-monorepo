<script lang="ts">
  import {
    TIMELINE_KIND_LABELS,
    adminKeys,
    adminRenewal,
    adminStatusView,
    fetchAdminSubscription,
    formatDateTime,
    sourceLabel,
    type AdminSubscriptionTimelineItem,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { INDIAN_STATES } from '@ocopus/domain';
  import { Badge, ErrorState, Sheet, Skeleton, StatusBadge } from '@ocopus/ui';
  import { billingDate, paise } from '$lib/billing/copy';

  /**
   * pa07, the subscription drawer (phase A, read only): the strip (plan,
   * status, MRR, renews or ends, source), the billing details with the GSTIN
   * masked by the server, and the timeline newest first (MRR movements,
   * webhook events, payments, admin actions). Actions arrive in phase B.
   */
  interface Props {
    open: boolean;
    id: string | null;
    client: PolicyClient;
  }

  let { open = $bindable(false), id, client }: Props = $props();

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
      {@const status = adminStatusView(s)}
      {@const renewal = adminRenewal(s)}
      <Sheet.Header class="pr-12">
        <Sheet.Title>{s.businessName ?? 'No business yet'}</Sheet.Title>
        <Sheet.Description class="flex flex-wrap items-baseline gap-x-2">
          <span>{s.payerEmailMasked ?? 'No payer'}</span>
          {#if s.dodoSubscriptionId}<span class="font-mono text-xs break-all"
              >{s.dodoSubscriptionId}</span
            >{/if}
        </Sheet.Description>
        {#if s.needsBusiness}<Badge tone="warning" class="mt-1 self-start">Needs a business</Badge
          >{/if}
      </Sheet.Header>

      <dl class="grid grid-cols-2 gap-x-6 gap-y-4 border-y py-4 sm:grid-cols-3">
        <div class="flex flex-col gap-1">
          <dt class="text-xs text-muted-foreground">Plan</dt>
          <dd class="text-sm font-medium">{s.plan.displayName}</dd>
        </div>
        <div class="flex flex-col items-start gap-1">
          <dt class="text-xs text-muted-foreground">Status</dt>
          <dd><StatusBadge tone={status.tone} label={status.label} /></dd>
        </div>
        <div class="flex flex-col gap-1">
          <dt class="text-xs text-muted-foreground">MRR</dt>
          <dd class="text-sm font-medium tabular-nums">
            {s.mrrPaise > 0 ? paise(s.mrrPaise, s.currency) : '—'}
          </dd>
        </div>
        <div class="flex flex-col gap-1">
          <dt class="text-xs text-muted-foreground">{renewal?.label ?? 'Renews or ends'}</dt>
          <dd class="text-sm font-medium tabular-nums">
            {renewal ? billingDate(renewal.at) : '—'}
          </dd>
        </div>
        <div class="flex flex-col gap-1">
          <dt class="text-xs text-muted-foreground">Source</dt>
          <dd class="text-sm font-medium">{sourceLabel(s.source)}</dd>
        </div>
      </dl>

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
                    >{formatDateTime(item.at)}{item.status ? ` · ${item.status}` : ''}</time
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
