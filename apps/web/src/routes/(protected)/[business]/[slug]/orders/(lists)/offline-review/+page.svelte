<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    OFFLINE_FLAG_TEXT,
    fetchOfflineReviews,
    formatMoney,
    offlineReviewKeys,
    ordersKeys,
    resolveOfflineReview,
    toPresentedError,
    uiDateLocale,
    type OfflineReviewItem,
    type OfflineReviewList,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import type { OfflineFlag } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    EmptyState,
    Icon,
    SegmentedControl,
    Skeleton,
    StatusBadge,
    toast,
  } from '@ocopus/ui';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { getWorkspace } from '$lib/orders/workspace';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';

  /**
   * Orders › Offline review (OFF-04, offline-write-brief §4.8, §12.4,
   * BE-OFF-09): orders the tills took offline that the server committed
   * with something to look at (re-priced, sold while sold out, cash over
   * the bill, a till whose records were out of order, …), grouped by till
   * and day. A manager reads what happened and acknowledges it; a flag a
   * later sync adds brings the order back. Plain rows, hairline dividers.
   */
  const w = getWorkspace();
  const p = $derived(w.page);
  const queryClient = useQueryClient();
  let status = $state<'open' | 'resolved'>('open');

  const list = createQuery(() => ({
    queryKey: offlineReviewKeys.list(p.businessId, status),
    queryFn: () => fetchOfflineReviews(w.client, p.businessId, status),
    enabled: p.access.offlineReview,
    staleTime: 15_000,
  }));
  const section = sectionState(
    () => list,
    () => ({
      isEmpty: (d: OfflineReviewList) =>
        d.items.length === 0 && d.stuck.length === 0 && !d.devices.some((x) => x.chainBrokenAt),
    }),
  );

  const fmtMoney = (n: number) => formatMoney(n.toFixed(2), p.currency);
  function at(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions): string {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat(uiDateLocale(), { ...opts, timeZone: p.timezone }).format(
        Date.parse(iso),
      );
    } catch {
      return '';
    }
  }
  const time = (iso: string | null | undefined) =>
    at(iso, { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = (iso: string | null | undefined) =>
    at(iso, { weekday: 'short', day: 'numeric', month: 'short' });
  const label = (i: OfflineReviewItem) =>
    i.callLabel ?? (i.dailyNumber != null ? String(i.dailyNumber) : i.orderNumber);

  interface Group {
    key: string;
    title: string;
    items: OfflineReviewItem[];
  }
  function groups(d: OfflineReviewList): Group[] {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const out = new Map<string, Group>();
    for (const i of d.items) {
      const when = i.capturedAt ?? i.createdAt;
      const key = `${i.deviceId ?? 'none'}|${day(when)}`;
      const g = out.get(key) ?? {
        key,
        title: `${i.deviceName ?? m.offline_review_unknown_till()} · ${day(when)}`,
        items: [],
      };
      g.items.push(i);
      out.set(key, g);
    }
    return [...out.values()];
  }

  let resolving = $state<string | null>(null);
  async function acknowledge(i: OfflineReviewItem) {
    resolving = i.orderId;
    try {
      await resolveOfflineReview(w.client, p.businessId, i.orderId, i.openFlags as OfflineFlag[]);
      toast.success(m.offline_review_acknowledged({ label: label(i) }));
      await queryClient.invalidateQueries({ queryKey: offlineReviewKeys.all(p.businessId) });
      // The tab count (`orders/counts`).
      void queryClient.invalidateQueries({ queryKey: ordersKeys.counts(p.businessId) });
    } catch (e) {
      toast.error(m.offline_review_ack_failed(), { description: toPresentedError(e).message });
    } finally {
      resolving = null;
    }
  }

  const FIGURE: Record<string, () => string> = {
    deviceTotal: m.offline_review_till_total,
    serverTotal: m.offline_review_server_total,
    capturedTotal: m.offline_review_till_total,
    excess: m.offline_review_extra_cash,
  };
  function figures(i: OfflineReviewItem): { label: string; value: string }[] {
    const out: { label: string; value: string }[] = [];
    for (const d of i.details) {
      for (const [k, v] of Object.entries(d.figures ?? {})) {
        const name = FIGURE[k.split('.').pop() ?? k]?.();
        if (name && !out.some((x) => x.label === name))
          out.push({ label: name, value: fmtMoney(v) });
      }
    }
    return out.slice(0, 4);
  }
</script>

<svelte:head><title>{m.offline_review_page_title({ business: p.businessName })}</title></svelte:head
>

{#if !p.access.offlineReview}
  <StateNotice
    icon="forbidden"
    title={m.offline_review_forbidden_title()}
    body={m.offline_review_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-6" data-offline-review>
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div class="max-w-2xl">
        <h2 class="text-lg font-semibold text-foreground">{m.offline_review_title()}</h2>
        <p class="text-sm text-muted-foreground">
          {m.offline_review_lead()}
        </p>
      </div>
      <SegmentedControl
        aria-label={m.offline_review_show()}
        size="touch"
        value={status}
        onValueChange={(v) => (status = v === 'resolved' ? 'resolved' : 'open')}
        options={[
          {
            value: 'open',
            label: m.offline_review_to_check(),
            count: status === 'open' ? (list.data?.open ?? null) : null,
          },
          { value: 'resolved', label: m.offline_review_checked() },
        ]}
      />
    </div>

    <SectionView
      state={section.current}
      noun={m.orders_noun_offline_review()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col divide-y border-y">
          {#each [0, 1, 2] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-6 w-12" /><Skeleton class="h-4 w-56" /><Skeleton
                class="ml-auto h-10 w-28"
              />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          align="start"
          icon="check-circle"
          level={3}
          title={status === 'open'
            ? m.offline_review_empty_open()
            : m.offline_review_empty_resolved()}
          description={status === 'open'
            ? m.offline_review_empty_open_body()
            : m.offline_review_empty_resolved_body()}
        />
      {/snippet}
      {#snippet data(d)}
        {#if d.devices.some((x) => x.chainBrokenAt) || d.stuck.length > 0}
          <section aria-label={m.offline_review_tills()} class="flex flex-col divide-y border-y">
            {#each d.devices.filter((x) => x.chainBrokenAt) as dev (dev.deviceId)}
              <p class="flex items-start gap-3 py-3 text-sm" data-chain-broken>
                <Icon name="warning" size={20} class="shrink-0 text-destructive" />
                <span>
                  <RichText
                    text={m.offline_review_chain_broken({
                      till: slot('till'),
                      when: `${day(dev.chainBrokenAt)} ${time(dev.chainBrokenAt)}`,
                    })}
                  >
                    {#snippet part()}<span class="font-medium text-foreground">{dev.name}</span
                      >{/snippet}
                  </RichText>
                </span>
              </p>
            {/each}
            {#if d.stuck.length > 0}
              <p class="flex items-start gap-3 py-3 text-sm">
                <Icon name="time" size={20} class="shrink-0 text-warning" />
                <span class="text-muted-foreground">
                  {m.offline_review_stuck({
                    count: d.stuck.length,
                    tills: [
                      ...new Set(d.stuck.map((s) => s.deviceName ?? m.offline_review_a_till())),
                    ].join(', '),
                  })}
                </span>
              </p>
            {/if}
          </section>
        {/if}
        {#each groups(d) as g (g.key)}
          <section aria-label={g.title} class="flex flex-col">
            <h3 class="pb-2 text-sm font-medium text-muted-foreground">{g.title}</h3>
            <ul class="flex flex-col divide-y border-y">
              {#each g.items as i (i.orderId)}
                {@const shown = (status === 'open' ? i.openFlags : i.flags) as OfflineFlag[]}
                <li
                  class="flex flex-wrap items-start gap-x-6 gap-y-3 py-4"
                  data-review-item={i.orderId}
                >
                  <div class="flex w-24 shrink-0 flex-col">
                    <a
                      class="inline-flex min-h-11 items-center font-mono text-[1.0625rem] font-semibold text-foreground underline-offset-4 hover:underline"
                      href={`${p.tenant}/orders/${i.orderId}`}>{label(i)}</a
                    >
                    <span class="text-xs text-muted-foreground">{i.offlineRef ?? ''}</span>
                  </div>
                  <div class="flex min-w-0 flex-1 flex-col gap-2">
                    <p class="text-sm text-muted-foreground">
                      {i.actorName
                        ? m.offline_review_taken_by({
                            time: time(i.capturedAt ?? i.createdAt),
                            name: i.actorName,
                          })
                        : m.offline_review_taken({ time: time(i.capturedAt ?? i.createdAt) })} · {fmtMoney(
                        i.total,
                      )} · {i.balanceDue > 0
                        ? m.offline_review_due({ amount: fmtMoney(i.balanceDue) })
                        : m.offline_review_paid()}
                    </p>
                    <ul class="flex flex-col gap-1.5">
                      {#each shown as f (f)}
                        <li class="flex flex-wrap items-baseline gap-x-2 text-sm">
                          <span class="font-medium text-foreground"
                            >{OFFLINE_FLAG_TEXT[f]?.title ?? f}</span
                          >
                          <span class="text-muted-foreground"
                            >{OFFLINE_FLAG_TEXT[f]?.action ?? ''}</span
                          >
                        </li>
                      {/each}
                    </ul>
                    {#if figures(i).length > 0}
                      <dl class="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                        {#each figures(i) as fig (fig.label)}
                          <div class="flex gap-2">
                            <dt class="text-muted-foreground">{fig.label}</dt>
                            <dd class="font-medium text-foreground tabular-nums">{fig.value}</dd>
                          </div>
                        {/each}
                      </dl>
                    {/if}
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    {#if status === 'open'}
                      {#if p.access.offlineReviewResolve}
                        <Button
                          size="touch"
                          variant="outline"
                          aria-label={m.offline_review_ack_order({ label: label(i) })}
                          loading={resolving === i.orderId}
                          onclick={() => void acknowledge(i)}>{m.offline_review_ack()}</Button
                        >
                      {/if}
                    {:else}
                      <StatusBadge
                        tone="success"
                        label={i.reviewedByName
                          ? m.offline_review_checked_by({ name: i.reviewedByName })
                          : m.offline_review_checked()}
                      />
                    {/if}
                    {#if i.status === 'cancelled'}<Badge tone="neutral"
                        >{m.orders_status_cancelled()}</Badge
                      >{/if}
                  </div>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      {/snippet}
    </SectionView>
  </div>
{/if}
