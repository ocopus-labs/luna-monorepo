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
    type DrawerSession,
    type DrawerSessionDetail,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    ErrorState,
    Icon,
    Kpi,
    KpiGrid,
    LedgerTable,
    PageEmpty,
    PageHeader,
    Section,
    createDataTable,
    moneyColumn,
    moneyText,
    cellMoneyText,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { WaterfallChart } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { drawerSteps, ledgerRows } from '$lib/finance/drawer';
  import { differenceView, money } from '$lib/finance/format';
  import CloseDrawerSheet from '$lib/finance/CloseDrawerSheet.svelte';
  import Movements from '$lib/finance/Movements.svelte';
  import OpenDrawerDialog from '$lib/finance/OpenDrawerDialog.svelte';
  import SessionSheet from '$lib/finance/SessionSheet.svelte';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The cash drawer (finance-brief §5.2, PRD 13 FIN-FR-21..27; UI-4d
   * Overview). Everyone sees the current session; OWN/FO/MGR/STAFF open and
   * close it; MANAGER+ read history. The expected amount, the totals and the
   * movements are the server's (BE-FIN-01); the page polls every 30 s. The
   * lead answers "how much cash should be in the drawer"; the waterfall shows
   * how it got there (opening float → cash in → cash out → expected), with the
   * exact ledger beside it. A failed load hides Open: it never says "Drawer
   * closed" after an error. A blind count (STAFF, D7) is the server's call:
   * the response says `blind` and carries no expected amount, difference,
   * totals or movements, so the page shows only the float and the count.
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
    placeholderData: (prev: Awaited<ReturnType<typeof fetchDrawerHistory>> | undefined) => prev,
  }));

  const session = $derived(current.data?.session ?? null);
  const cur = $derived(current.data?.currency ?? p?.currency ?? 'INR');
  const blind = $derived(!!current.data?.blind);
  const totals = $derived(blind ? null : (session?.totals ?? null));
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
  const closedLine = $derived(
    lastClose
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
  );
  /** Never opened: the page is one first-run step (the header doesn't repeat it). */
  const neverOpened = $derived(current.isSuccess && !session && !lastClose && !justClosed);
  const openedBy = $derived(session?.openedBy?.name ?? m.finance_someone());
  /** The lead: the expected cash; a blind count sees the float; closed says when and how it closed. */
  const leadKpi = $derived.by(() => {
    if (session && blind)
      return {
        label: m.finance_ledger_opening(),
        amount: session.openingAmount as number | null,
        value: undefined,
        sub: m.finance_drawer_blind_hint(),
        subTone: 'default' as const,
      };
    if (session)
      return {
        label: m.finance_expected_in_drawer(),
        amount: session.expectedAmount,
        value: undefined,
        sub: m.finance_drawer_opened_with({
          amount: moneyText(session.openingAmount, cur)?.short ?? '',
        }),
        subTone: 'default' as const,
      };
    return {
      label: m.finance_drawer(),
      amount: undefined,
      value: current.isPending ? null : m.finance_drawer_closed_value(),
      sub: current.isPending ? null : closedLine,
      subTone: lastDiff?.tone === 'destructive' ? ('warning' as const) : ('default' as const),
    };
  });
  const steps = $derived(totals ? drawerSteps(totals, cur) : []);
  const cashOut = $derived(totals ? totals.refundsTotal + totals.payoutsTotal : 0);
  const cashOutCount = $derived(totals ? totals.refundsCount + totals.payoutsCount : 0);
  const updated = $derived(
    current.dataUpdatedAt
      ? m.finance_drawer_updated({ time: time(new Date(current.dataUpdatedAt).toISOString()) })
      : null,
  );

  // ── History (MANAGER+) on the shared table ─────────────────────────────
  const columns: ColumnDef<DrawerSession>[] = [
    textColumn<DrawerSession>({
      id: 'date',
      header: m.finance_col_date(),
      value: (s) => (p ? formatDate(s.openedAt, { timeZone: p.timezone }) : ''),
      sub: (s) =>
        s.closedAt
          ? `${time(s.openedAt)} – ${time(s.closedAt)}`
          : m.finance_drawer_range_open({ start: time(s.openedAt) }),
      tag: (s) => (s.notes ? m.finance_drawer_has_note_sr() : null),
      primary: true,
      def: { enableSorting: false, size: 200 },
    }),
    textColumn<DrawerSession>({
      id: 'people',
      header: m.finance_drawer_opened_by(),
      value: (s) => s.openedBy?.name ?? '',
      sub: (s) =>
        s.status === 'open'
          ? m.finance_drawer_still_open()
          : s.closedBy?.name
            ? m.finance_u4_drawer_closed_by_name({ name: s.closedBy.name })
            : null,
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
    moneyColumn<DrawerSession>({
      id: 'expected',
      header: m.finance_close_expected(),
      amount: (s) => s.expectedAmount,
      currency: (s) => s.currency,
      sub: (s) =>
        m.finance_u4_drawer_float({ amount: cellMoneyText(s.openingAmount, s.currency)?.short ?? '' }),
      def: { enableSorting: false },
    }),
    moneyColumn<DrawerSession>({
      id: 'counted',
      header: m.finance_counted(),
      amount: (s) => s.actualAmount,
      currency: (s) => s.currency,
      def: { enableSorting: false },
    }),
    textColumn<DrawerSession>({
      id: 'difference',
      header: m.finance_difference(),
      value: (s) =>
        s.status === 'open' ? m.common_open() : differenceView(s.difference, s.currency).label,
      def: {
        enableSorting: false,
        meta: { numeric: true, cellClass: '' },
      },
    }),
  ];
  const model = createDataTable<DrawerSession>({
    get data() {
      return history.data?.sessions ?? [];
    },
    get rowCount() {
      return history.data?.total ?? 0;
    },
    columns,
    getRowId: (s) => s.id,
    mode: 'server',
    features: { pagination: { pageSizes: [HISTORY_PAGE] } },
    state: {
      get pagination() {
        return { pageIndex: Math.floor(historyOffset / HISTORY_PAGE), pageSize: HISTORY_PAGE };
      },
    },
    onStateChange: (next) => {
      const off = next.pagination.pageIndex * HISTORY_PAGE;
      setParams({ offset: off > 0 ? String(off) : null });
    },
  });
  const historyStatus = $derived(
    history.isPending ? 'loading' : history.isError && !history.data ? 'error' : 'data',
  );
  const sessionHref = (s: DrawerSession) => {
    const url = new URL(page.url);
    url.searchParams.set('session', s.id);
    return `${url.pathname}${url.search}`;
  };
</script>

<svelte:head><title>{m.finance_drawer_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_drawer_title()} />
    <PageEmpty
      kind="restricted"
      title={m.finance_drawer_forbidden()}
      description={m.finance_ask_owner_need()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_drawer_title()}
      description={session ? undefined : m.finance_drawer_lead()}
    >
      {#snippet meta()}
        {#if session}
          {m.finance_drawer_open_since_by({ time: time(session.openedAt), name: openedBy })}{updated
            ? ` · ${updated}`
            : ''}
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if current.isSuccess}
          {#if session && access.close}
            <Button size="touch" onclick={() => (closeSheet = true)}
              ><Icon name="cash" size={20} />{m.finance_close_title()}</Button
            >
          {:else if !session && access.open && !neverOpened}
            <Button size="touch" onclick={() => (openDialog = true)}
              ><Icon name="cash" size={20} />{m.finance_open_submit()}</Button
            >
          {/if}
        {/if}
      {/snippet}
    </PageHeader>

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

    {#if current.isError && !current.data}
      <ErrorState
        title={m.finance_drawer_error()}
        message={current.error.message}
        onRetry={() => current.refetch()}
        class="items-start text-left"
      />
    {:else if neverOpened}
      <!-- Never opened: one next step, not a wall of zeros. -->
      <PageEmpty
        kind="first-run"
        icon="cash"
        title={m.finance_u4_drawer_first_title()}
        description={m.finance_u4_drawer_first_body()}
        action={access.open
          ? { label: m.finance_open_submit(), onclick: () => (openDialog = true), icon: 'cash' }
          : null}
      />
    {:else}
      <KpiGrid label={m.finance_drawer_title()} loading={current.isPending}>
        {#snippet lead()}
          <Kpi
            emphasis="lead"
            label={leadKpi.label}
            amount={leadKpi.amount}
            currency={cur}
            value={leadKpi.value}
            sub={leadKpi.sub}
            subTone={leadKpi.subTone}
            loading={current.isPending}
          />
        {/snippet}
        {#if session && totals}
          <Kpi
            label={m.finance_ledger_cash_sales()}
            amount={totals.salesTotal}
            currency={cur}
            sub={m.finance_drawer_sale_count({ count: totals.salesCount })}
          />
          {#if cashOutCount > 0}
            <Kpi
              label={m.finance_u4_drawer_cash_out()}
              amount={cashOut}
              currency={cur}
              sub={m.finance_u4_drawer_cash_out_sub({
                refunds: totals.refundsCount,
                payouts: totals.payoutsCount,
              })}
            />
          {/if}
          <Kpi
            label={m.finance_drawer_open_since()}
            value={time(session.openedAt)}
            sub={m.finance_by_name({ name: openedBy })}
          />
        {/if}
      </KpiGrid>

      {#if session && totals && session.expectedAmount !== null}
        <Section
          title={m.finance_reconciliation()}
          description={m.finance_u4_drawer_how_lead()}
          id="drawer-reconciliation"
        >
          <div class="grid gap-8 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] xl:gap-12">
            {#if steps.length > 2}
              <!-- Only with cash that moved: a float alone has nothing to explain. -->
              <WaterfallChart
                label={m.finance_u4_drawer_how_title()}
                description={m.finance_u4_drawer_how_lead()}
                {steps}
                scale={{ kind: 'money', currency: cur }}
                height="h-64"
              />
            {:else}
              <p class="text-sm text-muted-foreground">{m.finance_movements_empty()}</p>
            {/if}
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
          </div>
        </Section>
        {#if session.movements.length > 0}
          <Section
            title={m.finance_movements_caption()}
            count={session.movements.length}
            id="drawer-movements"
          >
            <Movements
              movements={session.movements}
              currency={cur}
              timezone={p.timezone}
              tenant={p.tenant}
            />
          </Section>
        {/if}
      {:else if session && blind}
        <Section title={m.finance_drawer_counting()} id="drawer-blind">
          <p class="max-w-prose text-[0.875rem] leading-6 text-muted-foreground">
            {m.finance_drawer_counting_body()}
          </p>
        </Section>
      {/if}
    {/if}

    {#if access.history && !(neverOpened && (history.data?.total ?? 0) === 0)}
      <Section
        title={m.finance_u4_drawer_history()}
        count={history.data?.total ?? null}
        id="drawer-history"
      >
        <DataTable
          {model}
          label={m.finance_drawer_history_aria()}
          status={historyStatus}
          errorMessage={m.finance_drawer_history_error()}
          onRetry={() => history.refetch()}
          retrying={history.isFetching}
          rowHref={sessionHref}
          rowLabel={(s) => (p ? formatDate(s.openedAt, { timeZone: p.timezone }) : s.id)}
          stickyFirstColumn
          skeletonRows={4}
        >
          {#snippet empty()}
            <PageEmpty
              kind="first-run"
              level={3}
              title={m.finance_drawer_history_empty()}
              description={m.finance_drawer_history_empty_desc()}
            />
          {/snippet}
        </DataTable>
      </Section>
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
