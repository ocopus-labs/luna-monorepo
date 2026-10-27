<script lang="ts">
  import {
    HQ_TRANSFER_PAGE,
    HQ_TRANSFER_STATES,
    HQ_TRANSFER_WINDOWS,
    fetchHqTransfers,
    formatDate,
    hqKeys,
    hqTransferDaysFrom,
    hqTransferStateFrom,
    isBrandOwner,
    toSectionState,
    type HqTransferCurrency,
    type HqTransferRow,
    type HqTransfers,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    EmptyState,
    Field,
    Select,
    StatStrip,
    Table,
    type Stat,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqOutletList, { type HqOutletListRow } from '$lib/hq/HqOutletList.svelte';
  import HqTableSkeleton from '$lib/hq/HqTableSkeleton.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { count, money } from '$lib/hq/format';
  import {
    outletHref,
    transferStateLabel,
    transferStatusLabel,
    transitAgeLabel,
  } from '$lib/hq/oversight';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Transfers (RX-43 `hq/transfers`): stock moving between the brand's
   * outlets in the caller's scope. Not-dispatched, on-the-road (with how
   * long, valued at the sender's cost) and received with short or damaged
   * pieces in the window; per outlet, then the list. The state, window and
   * page are in the URL. A row opens at the outlet only where the caller
   * manages it (server-decided `openAt`).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();

  const state = $derived(hqTransferStateFrom(page.url.searchParams.get('state')));
  const days = $derived(hqTransferDaysFrom(page.url.searchParams.get('days')));
  /** The API pages up to offset 10,000. */
  const MAX_PAGE = Math.floor(10_000 / HQ_TRANSFER_PAGE);
  const offset = $derived(
    Math.min(MAX_PAGE, Math.max(0, Math.floor(Number(page.url.searchParams.get('page')) || 0))) *
      HQ_TRANSFER_PAGE,
  );

  const query = createQuery(() => ({
    queryKey: hqKeys.transfers(brand?.id ?? '', { state, days, offset }),
    queryFn: () => fetchHqTransfers(client, brand!.id, { state, days, offset }),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) => d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );

  function setParams(set: Record<string, string | null>) {
    const next = new URL(page.url);
    for (const [k, v] of Object.entries(set)) {
      if (v === null || v === '') next.searchParams.delete(k);
      else next.searchParams.set(k, v);
    }
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }

  const stateOptions = $derived(
    HQ_TRANSFER_STATES.map((s) => ({ value: s, label: transferStateLabel(s) })),
  );
  const windowOptions = $derived(
    HQ_TRANSFER_WINDOWS.map((d) => ({
      value: String(d),
      label: m.hq_tr_window({ days: String(d) }),
    })),
  );
  const skeletonLabels = $derived([
    m.hq_tr_stat_requested(),
    m.hq_tr_stat_in_transit(),
    m.hq_tr_stat_discrepancies(),
  ]);

  function stats(d: HqTransfers): Stat[] {
    const multi = d.currencies.length > 1;
    return [
      { id: 'requested', label: m.hq_tr_stat_requested(), value: count(d.summary.requested) },
      { id: 'transit', label: m.hq_tr_stat_in_transit(), value: count(d.summary.inTransit) },
      {
        id: 'received',
        label: m.hq_tr_stat_received({ days: String(d.days) }),
        value: count(d.summary.received),
      },
      {
        id: 'discrepancies',
        label: m.hq_tr_stat_discrepancies(),
        value: count(d.summary.discrepancies),
      },
      ...d.currencies.flatMap((c: HqTransferCurrency): Stat[] => [
        {
          id: `tv-${c.currency}`,
          label: multi
            ? m.hq_tr_stat_transit_value_in({ currency: c.currency })
            : m.hq_tr_stat_transit_value(),
          value: money(c.inTransitValue, c.currency),
        },
        {
          id: `sv-${c.currency}`,
          label: multi
            ? m.hq_tr_stat_short_value_in({ currency: c.currency })
            : m.hq_tr_stat_short_value(),
          value: money((Number(c.shortValue) + Number(c.damagedValue)).toFixed(2), c.currency),
        },
      ]),
    ];
  }

  /** The per-outlet table as phone rows (QA HQ-2): the same figures, stacked. */
  function phoneRows(d: HqTransfers): HqOutletListRow[] {
    return d.outlets.map((o) => {
      const short = (Number(o.shortValue) + Number(o.damagedValue)).toFixed(2);
      return {
        id: o.businessId,
        name: o.name,
        note: o.kind === 'warehouse' ? m.hq_kind_warehouse() : null,
        fields: [
          {
            id: 'requested',
            label: m.hq_tr_col_requested(),
            value: count(o.requested + o.awaitingDispatch),
          },
          {
            id: 'coming',
            label: m.hq_tr_col_coming(),
            value: count(o.inTransitIn),
            detail: d.money && o.inTransitIn > 0 ? money(o.inTransitInValue, o.currency) : null,
          },
          {
            id: 'going',
            label: m.hq_tr_col_going(),
            value: count(o.inTransitOut),
            detail: d.money && o.inTransitOut > 0 ? money(o.inTransitOutValue, o.currency) : null,
          },
          {
            id: 'oldest',
            label: m.hq_tr_col_oldest(),
            value:
              o.oldestInTransitDays === null
                ? '—'
                : m.hq_tr_days({ days: String(o.oldestInTransitDays) }),
          },
          { id: 'received', label: m.hq_tr_col_received(), value: count(o.received) },
          {
            id: 'discrepancies',
            label: m.hq_tr_col_discrepancies(),
            value: count(o.discrepancies),
            tone: o.discrepancies > 0 ? 'warning' : null,
            detail: d.money && o.discrepancies > 0 ? money(short, o.currency) : null,
          },
        ],
      };
    });
  }

  function value(t: HqTransferRow): string | null {
    return t.valueInTransit ?? t.valueSent;
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_transfers(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_transfers()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_tr_title()} lead={m.hq_tr_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <div class="flex flex-wrap items-end gap-x-6 gap-y-4">
    <Field.Root class="w-full sm:w-56">
      <Field.Label>{m.hq_tr_state_label()}</Field.Label>
      <Select
        value={state}
        options={stateOptions}
        onValueChange={(v) => setParams({ state: v === 'open' ? null : v, page: null })}
      />
    </Field.Root>
    <Field.Root class="w-full sm:w-48">
      <Field.Label>{m.hq_tr_window_label()}</Field.Label>
      <Select
        value={String(days)}
        options={windowOptions}
        onValueChange={(v) => setParams({ days: v === '30' ? null : v, page: null })}
      />
    </Field.Root>
  </div>

  <SectionView
    state={section}
    noun={m.hq_tr_noun()}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
  >
    {#snippet loading()}<HqTableSkeleton labels={skeletonLabels} columns={6} />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="transfer" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-10" data-testid="hq-transfers">
        <StatStrip stats={stats(d)} />

        {#if d.outlets.length > 0}
          <section aria-labelledby="hq-tr-ageing" class="flex flex-col gap-3">
            <h2 id="hq-tr-ageing" class="text-[0.9375rem] font-semibold text-foreground">
              {m.hq_tr_ageing_title()}
            </h2>
            <ul class="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              {#each d.summary.ageing as a (a.bucket)}
                {@const values = d.currencies.map((c) => ({
                  currency: c.currency,
                  v: c.ageing.find((x) => x.bucket === a.bucket)?.value ?? null,
                }))}
                <li class="flex flex-col gap-0.5 border-t pt-2" data-bucket={a.bucket}>
                  <span class="text-xs text-muted-foreground">{transitAgeLabel(a.bucket)}</span>
                  <span class="text-lg font-semibold text-foreground tabular-nums"
                    >{count(a.count)}</span
                  >
                  {#each values as v (v.currency)}
                    <span class="text-xs text-muted-foreground tabular-nums"
                      >{money(v.v, v.currency)}</span
                    >
                  {/each}
                </li>
              {/each}
            </ul>
          </section>

          <HqOutletList
            rows={phoneRows(d)}
            label={m.hq_tr_outlets_table()}
            testid="hq-transfers-list"
          />
          <Table.Root class="max-sm:hidden" label={m.hq_tr_outlets_table()}>
            <Table.Header>
              <Table.Row>
                <Table.Head
                  class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
                  >{m.hq_col_outlet()}</Table.Head
                >
                <Table.Head numeric>{m.hq_tr_col_requested()}</Table.Head>
                <Table.Head numeric>{m.hq_tr_col_coming()}</Table.Head>
                <Table.Head numeric>{m.hq_tr_col_going()}</Table.Head>
                <Table.Head numeric>{m.hq_tr_col_oldest()}</Table.Head>
                <Table.Head numeric>{m.hq_tr_col_received()}</Table.Head>
                <Table.Head numeric>{m.hq_tr_col_discrepancies()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.outlets as o (o.businessId)}
                <Table.Row data-outlet={o.businessId}>
                  <Table.Head
                    scope="row"
                    class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
                  >
                    <span class="flex max-w-40 min-w-0 flex-col sm:max-w-56">
                      <span class="truncate font-medium">{o.name}</span>
                      {#if o.kind === 'warehouse'}<span class="text-xs text-muted-foreground"
                          >{m.hq_kind_warehouse()}</span
                        >{/if}
                    </span>
                  </Table.Head>
                  <Table.Cell numeric>{count(o.requested + o.awaitingDispatch)}</Table.Cell>
                  <Table.Cell numeric>
                    <span class="flex flex-col items-end">
                      <span data-coming>{count(o.inTransitIn)}</span>
                      {#if d.money && o.inTransitIn > 0}<span class="text-xs text-muted-foreground"
                          >{money(o.inTransitInValue, o.currency)}</span
                        >{/if}
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric>
                    <span class="flex flex-col items-end">
                      <span>{count(o.inTransitOut)}</span>
                      {#if d.money && o.inTransitOut > 0}<span class="text-xs text-muted-foreground"
                          >{money(o.inTransitOutValue, o.currency)}</span
                        >{/if}
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric
                    >{o.oldestInTransitDays === null
                      ? '—'
                      : m.hq_tr_days({ days: String(o.oldestInTransitDays) })}</Table.Cell
                  >
                  <Table.Cell numeric>{count(o.received)}</Table.Cell>
                  <Table.Cell numeric>
                    <span class="flex flex-col items-end">
                      <span class={o.discrepancies > 0 ? 'text-warning-soft-foreground' : ''}
                        >{count(o.discrepancies)}</span
                      >
                      {#if d.money && o.discrepancies > 0}<span
                          class="text-xs text-muted-foreground"
                          >{money(
                            (Number(o.shortValue) + Number(o.damagedValue)).toFixed(2),
                            o.currency,
                          )}</span
                        >{/if}
                    </span>
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {/if}

        <section aria-labelledby="hq-tr-list" class="flex flex-col gap-3">
          <h2 id="hq-tr-list" class="text-[0.9375rem] font-semibold text-foreground">
            {transferStateLabel(d.state)}
          </h2>
          {#if d.transfers.length === 0}
            <EmptyState align="start" icon="transfer" title={m.hq_tr_empty()} />
          {:else}
            <Table.Root label={m.hq_tr_list_table()}>
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.hq_tr_col_transfer()}</Table.Head>
                  <Table.Head>{m.hq_tr_col_route()}</Table.Head>
                  <Table.Head numeric>{m.hq_tr_col_age()}</Table.Head>
                  {#if d.money}<Table.Head numeric>{m.hq_tr_col_value()}</Table.Head>{/if}
                  <Table.Head><span class="sr-only">{m.hq_tr_open()}</span></Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each d.transfers as t (t.id)}
                  {@const href = outletHref(t.openAt, `/inventory/transfers/${t.id}`)}
                  <Table.Row data-transfer={t.id}>
                    <Table.Cell>
                      <span class="flex min-w-0 flex-col gap-1">
                        <span class="truncate font-medium text-foreground"
                          >{t.documentNumber ?? m.hq_tr_no_doc()}</span
                        >
                        <span class="flex flex-wrap items-center gap-1.5">
                          <Badge tone={t.status === 'received' ? 'success' : 'neutral'}
                            >{transferStatusLabel(t.status)}</Badge
                          >
                          {#if t.discrepancy}<Badge tone="warning">{m.hq_tr_short_badge()}</Badge
                            >{/if}
                        </span>
                      </span>
                    </Table.Cell>
                    <Table.Cell class="whitespace-normal">
                      <span class="flex min-w-0 flex-col">
                        <span class="text-foreground"
                          >{m.hq_tr_route({ from: t.from.name, to: t.to.name })}</span
                        >
                        <span class="text-xs text-muted-foreground"
                          >{formatDate(t.closedAt ?? t.dispatchedAt ?? t.createdAt)}</span
                        >
                      </span>
                    </Table.Cell>
                    <Table.Cell numeric>
                      {#if t.daysInTransit === null}
                        <span class="text-muted-foreground">—</span>
                      {:else}
                        <span
                          class={t.ageing === 'd15_plus' ? 'text-warning-soft-foreground' : ''}
                          data-age={t.ageing}
                          >{m.hq_tr_days({ days: String(t.daysInTransit) })}</span
                        >
                      {/if}
                    </Table.Cell>
                    {#if d.money}
                      <Table.Cell numeric>
                        <span class="flex flex-col items-end">
                          <span>{money(value(t), t.currency)}</span>
                          {#if t.discrepancy}<span class="text-xs text-muted-foreground"
                              >{money(
                                (Number(t.valueShort) + Number(t.valueDamaged)).toFixed(2),
                                t.currency,
                              )}</span
                            >{/if}
                        </span>
                      </Table.Cell>
                    {/if}
                    <Table.Cell>
                      {#if href}
                        <Button
                          size="sm"
                          variant="ghost"
                          {href}
                          aria-label={m.hq_tr_open_named({ from: t.from.name, to: t.to.name })}
                          >{m.hq_tr_open()}</Button
                        >
                      {/if}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            {#if d.total > HQ_TRANSFER_PAGE}
              {@const pageNo = Math.floor(offset / HQ_TRANSFER_PAGE)}
              <div class="flex flex-wrap items-center gap-3">
                <Button
                  variant="outline"
                  disabled={pageNo === 0}
                  onclick={() => setParams({ page: pageNo <= 1 ? null : String(pageNo - 1) })}
                  >{m.hq_tr_page_prev()}</Button
                >
                <span
                  class="text-sm text-muted-foreground tabular-nums"
                  role="status"
                  aria-live="polite"
                  >{m.hq_tr_page_of({
                    from: String(offset + 1),
                    to: String(offset + d.transfers.length),
                    total: String(d.total),
                  })}</span
                >
                <Button
                  variant="outline"
                  disabled={offset + d.transfers.length >= d.total}
                  onclick={() => setParams({ page: String(pageNo + 1) })}
                  >{m.hq_tr_page_next()}</Button
                >
              </div>
            {/if}
          {/if}
        </section>
        <p class="text-[0.8125rem] text-muted-foreground">{m.hq_tr_note()}</p>
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}
