<script lang="ts">
  import {
    OFFLINE_FLAG_TEXT,
    fetchOfflineReviews,
    formatMoney,
    offlineReviewKeys,
    ordersKeys,
    resolveOfflineReview,
    toPresentedError,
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
      return new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: p.timezone }).format(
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
        title: `${i.deviceName ?? 'Unknown till'} · ${day(when)}`,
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
      toast.success(`Order ${label(i)} acknowledged`);
      await queryClient.invalidateQueries({ queryKey: offlineReviewKeys.all(p.businessId) });
      // The tab count (`orders/counts`).
      void queryClient.invalidateQueries({ queryKey: ordersKeys.counts(p.businessId) });
    } catch (e) {
      toast.error("Couldn't acknowledge it", { description: toPresentedError(e).message });
    } finally {
      resolving = null;
    }
  }

  const FIGURE: Record<string, string> = {
    deviceTotal: "Till's total",
    serverTotal: "Server's total",
    capturedTotal: "Till's total",
    excess: 'Extra cash',
  };
  function figures(i: OfflineReviewItem): { label: string; value: string }[] {
    const out: { label: string; value: string }[] = [];
    for (const d of i.details) {
      for (const [k, v] of Object.entries(d.figures ?? {})) {
        const name = FIGURE[k.split('.').pop() ?? k];
        if (name && !out.some((x) => x.label === name))
          out.push({ label: name, value: fmtMoney(v) });
      }
    }
    return out.slice(0, 4);
  }
</script>

<svelte:head><title>Offline review · Orders · {p.businessName}</title></svelte:head>

{#if !p.access.offlineReview}
  <StateNotice
    icon="forbidden"
    title="Offline review is for managers"
    body="Ask a manager or the owner to check orders taken offline."
  />
{:else}
  <div class="flex flex-col gap-6" data-offline-review>
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div class="max-w-2xl">
        <h2 class="text-lg font-semibold text-foreground">Offline review</h2>
        <p class="text-sm text-muted-foreground">
          Sales the tills took without the internet that need a look: a price that changed, an item
          sold while sold out, more cash than the bill. Acknowledge each once you've checked.
        </p>
      </div>
      <SegmentedControl
        aria-label="Show"
        size="touch"
        value={status}
        onValueChange={(v) => (status = v === 'resolved' ? 'resolved' : 'open')}
        options={[
          {
            value: 'open',
            label: 'To check',
            count: status === 'open' ? (list.data?.open ?? null) : null,
          },
          { value: 'resolved', label: 'Checked' },
        ]}
      />
    </div>

    <SectionView
      state={section.current}
      noun="offline review"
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
          title={status === 'open' ? 'Nothing to check' : 'Nothing checked yet'}
          description={status === 'open'
            ? 'Orders taken offline that went through cleanly never show here.'
            : 'Orders you acknowledge show here for 30 days.'}
        />
      {/snippet}
      {#snippet data(d)}
        {#if d.devices.some((x) => x.chainBrokenAt) || d.stuck.length > 0}
          <section aria-label="Tills" class="flex flex-col divide-y border-y">
            {#each d.devices.filter((x) => x.chainBrokenAt) as dev (dev.deviceId)}
              <p class="flex items-start gap-3 py-3 text-sm" data-chain-broken>
                <Icon name="warning" size={20} class="shrink-0 text-destructive" />
                <span
                  ><span class="font-medium text-foreground">{dev.name}</span>
                  <span class="text-muted-foreground"
                    >had missing or edited records from {day(dev.chainBrokenAt)}
                    {time(dev.chainBrokenAt)}. Check the device and who used it.</span
                  ></span
                >
              </p>
            {/each}
            {#if d.stuck.length > 0}
              <p class="flex items-start gap-3 py-3 text-sm">
                <Icon name="time" size={20} class="shrink-0 text-warning" />
                <span class="text-muted-foreground">
                  {d.stuck.length}
                  {d.stuck.length === 1 ? 'command is' : 'commands are'} stuck on
                  {[...new Set(d.stuck.map((s) => s.deviceName ?? 'a till'))].join(', ')}. The till
                  retries every hour; if it keeps failing, contact support.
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
                      Taken {time(i.capturedAt ?? i.createdAt)}{i.actorName
                        ? ` by ${i.actorName}`
                        : ''} · {fmtMoney(i.total)}{i.balanceDue > 0
                        ? ` · ${fmtMoney(i.balanceDue)} due`
                        : ' · paid'}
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
                          aria-label={`Acknowledge order ${label(i)}`}
                          loading={resolving === i.orderId}
                          onclick={() => void acknowledge(i)}>Acknowledge</Button
                        >
                      {/if}
                    {:else}
                      <StatusBadge
                        tone="success"
                        label={`Checked${i.reviewedByName ? ` by ${i.reviewedByName}` : ''}`}
                      />
                    {/if}
                    {#if i.status === 'cancelled'}<Badge tone="neutral">Cancelled</Badge>{/if}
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
