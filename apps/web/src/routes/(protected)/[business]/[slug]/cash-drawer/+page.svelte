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
  let notice = $state<{ tone: 'info' | 'warning'; text: string } | null>(null);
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
    if (key === today) return `today ${time(iso)}`;
    if (key === addDays(today, -1)) return `yesterday ${time(iso)}`;
    return formatDateTime(iso, { timeZone: p.timezone });
  }

  const lastClose = $derived(current.data?.lastClosed ?? null);
  const lastDiff = $derived(lastClose && !blind ? differenceView(lastClose.difference, cur) : null);

  const lead = $derived<Figure>(
    session
      ? blind
        ? {
            id: 'open',
            label: 'Opening float',
            value: money(session.openingAmount, cur),
            hint: 'You count the cash when you close.',
          }
        : {
            id: 'expected',
            label: 'Expected in drawer',
            value: session.expectedAmount === null ? null : money(session.expectedAmount, cur),
            hint: `Opened with ${money(session.openingAmount, cur)}`,
            title: 'Opening float plus cash sales, minus cash refunds, from the server.',
          }
      : {
          id: 'closed',
          label: 'Drawer',
          value: 'Closed',
          tone: 'muted',
          hint: lastClose
            ? `Closed ${when(lastClose.closedAt)} by ${lastClose.closedBy?.name ?? 'someone'}${lastDiff ? ` · ${lastDiff.label.toLowerCase()}` : ''}`
            : 'Not opened yet. Count the float to start.',
        },
  );
  const totals = $derived(blind ? null : (session?.totals ?? null));
  const figures = $derived<Figure[]>(
    session && totals
      ? [
          {
            id: 'sales',
            label: 'Cash sales',
            value: signed(totals.salesTotal, cur),
            hint: `${totals.salesCount} ${totals.salesCount === 1 ? 'sale' : 'sales'}`,
          },
          {
            id: 'refunds',
            label: 'Cash refunds',
            value: totals.refundsTotal > 0 ? minus(totals.refundsTotal, cur) : money(0, cur),
            hint: `${totals.refundsCount} ${totals.refundsCount === 1 ? 'refund' : 'refunds'}`,
          },
          {
            id: 'opened',
            label: 'Open since',
            value: time(session.openedAt),
            hint: `by ${session.openedBy?.name ?? 'someone'}`,
          },
        ]
      : [],
  );
  const updated = $derived(
    current.dataUpdatedAt ? `Updated ${time(new Date(current.dataUpdatedAt).toISOString())}` : null,
  );
</script>

<svelte:head><title>Cash drawer{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title="Your role can’t see the cash drawer"
    body="Ask an owner if you need it."
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          Cash drawer
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {#if session}
            Open since {time(session.openedAt)} · by {session.openedBy?.name ?? 'someone'}{updated
              ? ` · ${updated}`
              : ''}
          {:else}
            Cash in the till: the float, cash sales and refunds, counted at close.
          {/if}
        </p>
      </div>
      {#if current.isSuccess}
        {#if session && access.close}
          <Button size="touch" onclick={() => (closeSheet = true)}
            ><Icon name="cash" size={20} />Close drawer</Button
          >
        {:else if !session && access.open}
          <Button size="touch" onclick={() => (openDialog = true)}
            ><Icon name="cash" size={20} />Open drawer</Button
          >
        {/if}
      {/if}
    </header>

    {#if notice}
      <Alert tone={notice.tone}>{notice.text}</Alert>
    {/if}
    {#if justClosed?.blind}
      <Alert tone="success" title="Drawer closed">
        You counted {justClosed.actualAmount === null
          ? '—'
          : money(justClosed.actualAmount, justClosed.currency)}. A manager reviews the count.
      </Alert>
    {:else if justClosed && justClosed.expectedAmount !== null}
      {@const d = differenceView(justClosed.difference, justClosed.currency)}
      <Alert
        tone={d.tone === 'success' ? 'success' : d.tone === 'destructive' ? 'warning' : 'info'}
        title="Drawer closed"
      >
        Expected {money(justClosed.expectedAmount, justClosed.currency)}, counted {justClosed.actualAmount ===
        null
          ? '—'
          : money(justClosed.actualAmount, justClosed.currency)}: {d.label.toLowerCase()}.
      </Alert>
    {/if}

    {#if current.isPending}
      <div aria-busy="true" class="flex flex-col gap-6">
        <span class="sr-only">Loading the drawer…</span>
        <FigureStrip
          label="Cash drawer"
          loading
          lead={{ id: 'x', label: 'Drawer', value: null }}
          figures={access.history
            ? [
                { id: 'a', label: 'Cash sales', value: null },
                { id: 'b', label: 'Cash refunds', value: null },
                { id: 'c', label: 'Open since', value: null },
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
        title="Couldn’t load the drawer"
        message={current.error.message}
        onRetry={() => current.refetch()}
        class="items-start text-left"
      />
    {:else}
      <FigureStrip label="Cash drawer" {lead} {figures} />

      {#if session && !blind && totals && session.expectedAmount !== null}
        <div class="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
          <section aria-labelledby="ledger-h" class="flex flex-col gap-2">
            <h2 id="ledger-h" class="text-[0.9375rem] font-semibold text-foreground">
              Reconciliation
            </h2>
            <LedgerTable
              caption="Reconciliation"
              hideCaption
              size="touch"
              rows={ledgerRows(totals, cur)}
              total={{ label: 'Expected in drawer', amount: money(session.expectedAmount, cur) }}
            />
          </section>
          <section aria-labelledby="mov-h" class="flex flex-col gap-2">
            <h2 id="mov-h" class="text-[0.9375rem] font-semibold text-foreground">Movements</h2>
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
            Counting at close
          </h2>
          <p class="text-[0.875rem] leading-6 text-muted-foreground">
            Count what’s in the drawer when you close it. The expected amount and the takings stay
            with your manager, who reviews the count.
          </p>
        </section>
      {/if}
    {/if}

    {#if access.history}
      <section aria-labelledby="hist-h" class="flex flex-col gap-3">
        <h2 id="hist-h" class="text-[0.9375rem] font-semibold text-foreground">History</h2>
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
            title="Couldn’t load the history"
            message={history.error.message}
            onRetry={() => history.refetch()}
            class="items-start text-left"
          />
        {:else if (history.data?.sessions.length ?? 0) === 0}
          <EmptyState
            icon="history"
            align="start"
            title="No drawer sessions yet"
            description="Every open and close is kept here with its count."
          />
        {:else if history.data}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div class="overflow-x-auto" tabindex="0" role="region" aria-label="Drawer history">
            <table class="w-full min-w-[46rem] border-collapse text-[0.875rem] tabular-nums">
              <caption class="sr-only">Drawer history</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">Date</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Opened by</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Closed by</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Opening</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Expected</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Counted</th>
                  <th scope="col" class="py-2 text-right font-medium">Difference</th>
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
                        >{time(s.openedAt)}{s.closedAt ? ` – ${time(s.closedAt)}` : ' – open'}</span
                      >
                    </td>
                    <td class="py-2 pr-3 text-foreground">{s.openedBy?.name ?? '—'}</td>
                    <td class="py-2 pr-3 text-foreground"
                      >{s.status === 'open' ? 'Still open' : (s.closedBy?.name ?? '—')}</td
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
                        {#if s.notes}<span title="Has a close note"
                            ><Icon name="note" size={16} class="text-muted-foreground" /><span
                              class="sr-only">Has a close note.</span
                            ></span
                          >{/if}
                        {#if s.status === 'open'}<Badge tone="info">Open</Badge>{:else}<Badge
                            tone={d.tone}>{d.label}</Badge
                          >{/if}
                      </span>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <nav
            class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
            aria-label="History pages"
          >
            <span class="tabular-nums" role="status"
              >{historyOffset + 1}–{Math.min(history.data.total, historyOffset + HISTORY_PAGE)} of {history
                .data.total}</span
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
                  })}>Previous</Button
              >
              <Button
                variant="outline"
                size="sm"
                disabled={historyOffset + HISTORY_PAGE >= history.data.total}
                onclick={() => setParams({ offset: String(historyOffset + HISTORY_PAGE) })}
                >Next</Button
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
        notice = { tone: 'info', text: 'Someone already opened the drawer. Here it is.' };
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
        notice = {
          tone: 'warning',
          text: 'Someone else closed this drawer. Here is where it stands now.',
        };
        void refresh();
      }}
    />
  {/if}
  {#if access.history}
    <SessionSheet page={p} {client} {sessionId} onClose={() => setParams({ session: null })} />
  {/if}
{/if}
