<script lang="ts">
  import {
    addDays,
    dateKey,
    fetchDrawerCurrent,
    fetchDrawerHistory,
    financeKeys,
    formatDate,
    formatDateTime,
    formatTime,
    type DrawerSessionDetail,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    EmptyState,
    ErrorState,
    FigureStrip,
    Icon,
    LedgerTable,
    Skeleton,
    cn,
    type Figure,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { ledgerRows } from '$lib/finance/drawer';
  import { differenceView, minus, money, signed } from '$lib/finance/format';
  import CloseDrawerSheet from '$lib/finance/CloseDrawerSheet.svelte';
  import Movements from '$lib/finance/Movements.svelte';
  import OpenDrawerDialog from '$lib/finance/OpenDrawerDialog.svelte';
  import SessionSheet from '$lib/finance/SessionSheet.svelte';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The cash drawer (finance-brief §5.2, PRD 13 FIN-FR-21..27). Everyone sees
   * the current session; OWN/FO/MGR/STAFF open and close it; MANAGER+ read
   * history. The expected amount, the ledger and the movements are the
   * server's (BE-FIN-01); the page polls every 30 s while visible. A failed
   * load hides Open: it never says "Drawer closed" after an error. A blind
   * count (STAFF, D7) is the server's call too: the response says `blind`
   * and carries no expected amount, difference, totals or movements, so the
   * page shows only the float and what the caller counted.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.drawer);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const HISTORY_PAGE = 20;
  const params = $derived(page.url.searchParams);
  const historyOffset = $derived(Math.max(0, Number(params.get('offset')) || 0));
  const sessionId = $derived(params.get('session'));

  const current = createQuery(() => ({
    queryKey: financeKeys.drawerCurrent(p?.businessId ?? ''),
    queryFn: () => fetchDrawerCurrent(client, p!.businessId),
    enabled: !!p && !!access?.read,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  }));
  const history = createQuery(() => ({
    queryKey: financeKeys.drawerHistory(p?.businessId ?? '', historyOffset),
    queryFn: () => fetchDrawerHistory(client, p!.businessId, historyOffset, HISTORY_PAGE),
    enabled: !!p && !!access?.history,
  }));

  const session = $derived(current.data?.session ?? null);
  const cur = $derived(current.data?.currency ?? p?.currency ?? 'INR');
  const blind = $derived(!!current.data?.blind);
  let openDialog = $state(false);
  let closeSheet = $state(false);
  /** Which notice to show; the words are picked at render time (they follow the UI language). */
  let notice = $state<{ tone: 'info' | 'warning'; kind: 'already_open' | 'conflict' } | null>(null);
  let justClosed = $state<DrawerSessionDetail | null>(null);

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: financeKeys.drawer(p!.businessId) });
  }

  const time = (iso: string | null | undefined) =>
    iso && p ? formatTime(iso, { timeZone: p.timezone }) : '';
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  function when(iso: string | null | undefined): string {
    if (!iso || !p) return '';
    const key = dateKey(iso, { timeZone: p.timezone });
    if (key === today) return m.finance_when_today({ time: time(iso) });
    if (key === addDays(today, -1)) return m.finance_when_yesterday({ time: time(iso) });
    return formatDateTime(iso, { timeZone: p.timezone });
  }

  const lastClose = $derived(current.data?.lastClosed ?? null);
  const lastDiff = $derived(lastClose && !blind ? differenceView(lastClose.difference, cur) : null);

  const lead = $derived<Figure>(
    session
      ? blind
        ? {
            id: 'open',
            label: m.finance_ledger_opening(),
            value: money(session.openingAmount, cur),
            hint: m.finance_drawer_blind_hint(),
          }
        : {
            id: 'expected',
            label: m.finance_expected_in_drawer(),
            value: session.expectedAmount === null ? null : money(session.expectedAmount, cur),
            hint: m.finance_drawer_opened_with({ amount: money(session.openingAmount, cur) }),
            title: m.finance_drawer_expected_title(),
          }
      : {
          id: 'closed',
          label: m.finance_drawer(),
          value: m.finance_drawer_closed_value(),
          tone: 'muted',
          hint: lastClose
            ? lastDiff
              ? m.finance_drawer_closed_by_diff({
                  when: when(lastClose.closedAt),
                  name: lastClose.closedBy?.name ?? m.finance_someone(),
                  difference: lastDiff.label.toLowerCase(),
                })
              : m.finance_drawer_closed_by({
                  when: when(lastClose.closedAt),
                  name: lastClose.closedBy?.name ?? m.finance_someone(),
                })
            : m.finance_drawer_not_opened(),
        },
  );
  const totals = $derived(blind ? null : (session?.totals ?? null));
  const figures = $derived<Figure[]>(
    session && totals
      ? [
          {
            id: 'sales',
            label: m.finance_ledger_cash_sales(),
            value: signed(totals.salesTotal, cur),
            hint: m.finance_drawer_sale_count({ count: totals.salesCount }),
          },
          {
            id: 'refunds',
            label: m.finance_ledger_cash_refunds(),
            value: totals.refundsTotal > 0 ? minus(totals.refundsTotal, cur) : money(0, cur),
            hint: m.finance_gst_refund_count({ count: totals.refundsCount }),
          },
          {
            id: 'opened',
            label: m.finance_drawer_open_since(),
            value: time(session.openedAt),
            hint: m.finance_by_name({ name: session.openedBy?.name ?? m.finance_someone() }),
          },
        ]
      : [],
  );
  const updated = $derived(
    current.dataUpdatedAt
      ? m.finance_drawer_updated({ time: time(new Date(current.dataUpdatedAt).toISOString()) })
      : null,
  );
</script>

<svelte:head><title>{m.finance_drawer_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_drawer_forbidden()}
    body={m.finance_ask_owner_need()}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.finance_drawer_title()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {#if session}
            {m.finance_drawer_open_since_by({
              time: time(session.openedAt),
              name: session.openedBy?.name ?? m.finance_someone(),
            })}{updated ? ` · ${updated}` : ''}
          {:else}
            {m.finance_drawer_lead()}
          {/if}
        </p>
      </div>
      {#if current.isSuccess}
        {#if session && access.close}
          <Button size="touch" onclick={() => (closeSheet = true)}
            ><Icon name="cash" size={20} />{m.finance_close_title()}</Button
          >
        {:else if !session && access.open}
          <Button size="touch" onclick={() => (openDialog = true)}
            ><Icon name="cash" size={20} />{m.finance_open_submit()}</Button
          >
        {/if}
      {/if}
    </header>

    {#if notice}
      <Alert tone={notice.tone}
        >{notice.kind === 'already_open'
          ? m.finance_drawer_already_open()
          : m.finance_drawer_conflict()}</Alert
      >
    {/if}
    {#if justClosed?.blind}
      <Alert tone="success" title={m.finance_drawer_closed_alert()}>
        {m.finance_drawer_you_counted({
          amount:
            justClosed.actualAmount === null
              ? '—'
              : money(justClosed.actualAmount, justClosed.currency),
        })}
      </Alert>
    {:else if justClosed && justClosed.expectedAmount !== null}
      {@const d = differenceView(justClosed.difference, justClosed.currency)}
      <Alert
        tone={d.tone === 'success' ? 'success' : d.tone === 'destructive' ? 'warning' : 'info'}
        title={m.finance_drawer_closed_alert()}
      >
        {m.finance_drawer_closed_summary({
          expected: money(justClosed.expectedAmount, justClosed.currency),
          counted:
            justClosed.actualAmount === null
              ? '—'
              : money(justClosed.actualAmount, justClosed.currency),
          difference: d.label.toLowerCase(),
        })}
      </Alert>
    {/if}

    {#if current.isPending}
      <div aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">{m.finance_drawer_loading()}</span>
        <FigureStrip
          label={m.finance_drawer_title()}
          loading
          lead={{ id: 'x', label: m.finance_drawer(), value: null }}
          figures={access.history
            ? [
                { id: 'a', label: m.finance_ledger_cash_sales(), value: null },
                { id: 'b', label: m.finance_ledger_cash_refunds(), value: null },
                { id: 'c', label: m.finance_drawer_open_since(), value: null },
              ]
            : []}
        />
        {#if access.history}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}<div class="flex justify-between py-3">
                <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-24" />
              </div>{/each}
          </div>
        {/if}
      </div>
    {:else if current.isError && !current.data}
      <ErrorState
        title={m.finance_drawer_error()}
        message={current.error.message}
        onRetry={() => current.refetch()}
        class="items-start text-left"
      />
    {:else}
      <FigureStrip label={m.finance_drawer_title()} {lead} {figures} />

      {#if session && !blind && totals && session.expectedAmount !== null}
        <div class="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
          <section aria-labelledby="ledger-h" class="flex flex-col gap-2">
            <h2 id="ledger-h" class="text-[0.9375rem] font-semibold text-foreground">
              {m.finance_reconciliation()}
            </h2>
            <LedgerTable
              caption={m.finance_reconciliation()}
              hideCaption
              size="touch"
              rows={ledgerRows(totals, cur)}
              total={{
                label: m.finance_expected_in_drawer(),
                amount: money(session.expectedAmount, cur),
              }}
            />
          </section>
          <section aria-labelledby="mov-h" class="flex flex-col gap-2">
            <h2 id="mov-h" class="text-[0.9375rem] font-semibold text-foreground">
              {m.finance_movements_caption()}
            </h2>
            <Movements
              movements={session.movements}
              currency={cur}
              timezone={p.timezone}
              tenant={p.tenant}
            />
          </section>
        </div>
      {:else if session && blind}
        <section aria-labelledby="blind-h" class="flex max-w-prose flex-col gap-2">
          <h2 id="blind-h" class="text-[0.9375rem] font-semibold text-foreground">
            {m.finance_drawer_counting()}
          </h2>
          <p class="text-[0.875rem] leading-6 text-muted-foreground">
            {m.finance_drawer_counting_body()}
          </p>
        </section>
      {/if}
    {/if}

    {#if access.history}
      <section aria-labelledby="hist-h" class="flex flex-col gap-3">
        <h2 id="hist-h" class="text-[0.9375rem] font-semibold text-foreground">
          {m.finance_drawer_history()}
        </h2>
        {#if history.isPending}
          <div aria-busy="true" class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}<div class="flex gap-6 py-3.5">
                <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-28" /><Skeleton
                  class="ml-auto h-4 w-20"
                />
              </div>{/each}
          </div>
        {:else if history.isError && !history.data}
          <ErrorState
            level={3}
            title={m.finance_drawer_history_error()}
            message={history.error.message}
            onRetry={() => history.refetch()}
            class="items-start text-left"
          />
        {:else if (history.data?.sessions.length ?? 0) === 0}
          <EmptyState
            icon="history"
            align="start"
            title={m.finance_drawer_history_empty()}
            description={m.finance_drawer_history_empty_desc()}
          />
        {:else if history.data}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div
            class="overflow-x-auto"
            tabindex="0"
            role="region"
            aria-label={m.finance_drawer_history_aria()}
          >
            <table class="w-full min-w-[46rem] border-collapse text-[0.875rem] tabular-nums">
              <caption class="sr-only">{m.finance_drawer_history_aria()}</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_date()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.finance_drawer_opened_by()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium"
                    >{m.finance_drawer_closed_by_col()}</th
                  >
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.finance_drawer_opening()}</th
                  >
                  <th scope="col" class="py-2 pr-3 text-right font-medium"
                    >{m.finance_close_expected()}</th
                  >
                  <th scope="col" class="py-2 pr-3 text-right font-medium">{m.finance_counted()}</th
                  >
                  <th scope="col" class="py-2 text-right font-medium">{m.finance_difference()}</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each history.data.sessions as s (s.id)}
                  {@const d = differenceView(s.difference, s.currency)}
                  <tr class={cn('hover:bg-muted/50', sessionId === s.id && 'bg-muted/60')}>
                    <td class="py-2 pr-3">
                      <Button
                        variant="link"
                        class="min-h-11 px-0 font-medium text-foreground"
                        onclick={() => setParams({ session: s.id })}
                      >
                        {formatDate(s.openedAt, { timeZone: p.timezone })}
                      </Button>
                      <span class="block text-xs text-muted-foreground"
                        >{s.closedAt
                          ? `${time(s.openedAt)} – ${time(s.closedAt)}`
                          : m.finance_drawer_range_open({ start: time(s.openedAt) })}</span
                      >
                    </td>
                    <td class="py-2 pr-3 text-foreground">{s.openedBy?.name ?? '—'}</td>
                    <td class="py-2 pr-3 text-foreground"
                      >{s.status === 'open'
                        ? m.finance_drawer_still_open()
                        : (s.closedBy?.name ?? '—')}</td
                    >
                    <td class="py-2 pr-3 text-right text-muted-foreground"
                      >{money(s.openingAmount, s.currency)}</td
                    >
                    <td class="py-2 pr-3 text-right text-foreground"
                      >{s.expectedAmount === null ? '—' : money(s.expectedAmount, s.currency)}</td
                    >
                    <td class="py-2 pr-3 text-right text-foreground"
                      >{s.actualAmount === null ? '—' : money(s.actualAmount, s.currency)}</td
                    >
                    <td class="py-2 text-right">
                      <span class="inline-flex items-center gap-1.5">
                        {#if s.notes}<span title={m.finance_drawer_has_note()}
                            ><Icon name="note" size={16} class="text-muted-foreground" /><span
                              class="sr-only">{m.finance_drawer_has_note_sr()}</span
                            ></span
                          >{/if}
                        {#if s.status === 'open'}<Badge tone="info">{m.common_open()}</Badge
                          >{:else}<Badge tone={d.tone}>{d.label}</Badge>{/if}
                      </span>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <nav
            class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
            aria-label={m.finance_drawer_history_pages()}
          >
            <span class="tabular-nums" role="status"
              >{m.finance_rows_of({
                first: historyOffset + 1,
                last: Math.min(history.data.total, historyOffset + HISTORY_PAGE),
                total: history.data.total,
              })}</span
            >
            <span class="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={historyOffset === 0}
                onclick={() =>
                  setParams({
                    offset:
                      historyOffset - HISTORY_PAGE > 0
                        ? String(historyOffset - HISTORY_PAGE)
                        : null,
                  })}>{m.finance_previous()}</Button
              >
              <Button
                variant="outline"
                size="sm"
                disabled={historyOffset + HISTORY_PAGE >= history.data.total}
                onclick={() => setParams({ offset: String(historyOffset + HISTORY_PAGE) })}
                >{m.finance_next()}</Button
              >
            </span>
          </nav>
        {/if}
      </section>
    {/if}
  </div>

  {#if access.open}
    <OpenDrawerDialog
      bind:open={openDialog}
      businessId={p.businessId}
      currency={cur}
      {client}
      onOpened={() => {
        notice = null;
        justClosed = null;
        void refresh();
      }}
      onAlreadyOpen={() => {
        notice = { tone: 'info', kind: 'already_open' };
        void refresh();
      }}
    />
  {/if}
  {#if access.close && session}
    <CloseDrawerSheet
      bind:open={closeSheet}
      businessId={p.businessId}
      {session}
      currency={cur}
      {blind}
      {client}
      devices={current.data?.devices ?? []}
      timezone={p.timezone}
      onClosed={(closed) => {
        notice = null;
        justClosed = closed;
        void refresh();
      }}
      onConflict={() => {
        notice = { tone: 'warning', kind: 'conflict' };
        void refresh();
      }}
    />
  {/if}
  {#if access.history}
    <SessionSheet page={p} {client} {sessionId} onClose={() => setParams({ session: null })} />
  {/if}
{/if}
