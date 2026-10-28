<script lang="ts">
  import {
    fetchHqPurchasing,
    formatDate,
    hqKeys,
    isBrandOwner,
    toSectionState,
    type HqPurchasing,
    type HqPurchasingCurrency,
    type HqPurchasingOutlet,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    BucketBar,
    Cell,
    DataTable,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    StatusBadge,
    TableSkeleton,
    actionsColumn,
    countColumn,
    countText,
    createDataTable,
    moneyColumn,
    moneyText,
    namesText,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { allocationStateLabel, allocationStateTone } from '$lib/inventory/central-po';
  import { trimQty } from '$lib/inventory/transfers';
  import { outletHref } from '$lib/hq/oversight';
  import { PLANS_HREF, hqMeta, notIncludedText, shortOutletName } from '$lib/hq/page';
  import {
    actionHref,
    advanceSegments,
    ageingBuckets,
    daysSince,
    isFirstRun,
    isQuiet,
    leadOf,
    outletActions,
    poSegments,
    puCounts,
    receiptSegments,
    visibleOutlets,
    type PuCounts,
    type PuFilter,
  } from '$lib/hq/purchasing';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Purchasing (RX-43 `hq/purchasing`, UI-4a Report archetype): per
   * outlet in the caller's scope, its open purchase orders, goods received
   * but not billed, and what it owes its suppliers with the ageing, exactly
   * as its own Payables screen totals them (voided payments excluded).
   * Money per currency, only for roles that see it (the server nulls it);
   * the summary's context bars are the server's per-currency breakdowns.
   * Outlets with nothing open fold into the table's footnote; franchisees
   * sharing only the console and outlets the plan leaves out are named
   * there, never read.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();

  const query = createQuery(() => ({
    queryKey: hqKeys.purchasing(brand?.id ?? ''),
    queryFn: () => fetchHqPurchasing(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) =>
        d.outlets.length === 0 && d.notCovered.length === 0 && d.consoleOnly.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage, query.data?.asOf));

  let filter = $state<PuFilter>('all');
  const day = (iso: string | null) => (iso ? formatDate(iso) : '');
  const n = (v: string | null | undefined) => Number(v ?? 0);
  const short = (v: string | null | undefined, currency: string) =>
    moneyText(v ?? '0', currency)?.short ?? '';
  const outletsIn = (d: HqPurchasing, currency: string) =>
    d.outlets.filter((o) => o.currency === currency);
  const shortName = (name: string) => (brand ? shortOutletName(name, brand.name) : name);

  function receiptsSub(k: PuCounts, asOf: string): string | null {
    if (!k.receipts) return null;
    const days = daysSince(asOf, k.oldestReceipt);
    const date = day(k.oldestReceipt);
    return days > 30
      ? m.hq_pu_receipts_sub_old({ count: k.receipts, date, days: String(days) })
      : m.hq_pu_receipts_sub({ count: k.receipts, date });
  }
  const receiptsLate = (k: PuCounts, asOf: string) => daysSince(asOf, k.oldestReceipt) > 30;
  function approvalsSub(k: PuCounts): string {
    return k.approvalsAt.length === 1
      ? m.hq_pu_approve_at({ name: k.approvalsAt[0]!.name })
      : m.hq_pu_approve_at_many({ count: k.approvalsAt.length });
  }

  // ── The outlet table ──────────────────────────────────────────────────
  const money = $derived(query.data?.money ?? false);
  const rows = $derived(query.data ? visibleOutlets(query.data.outlets, filter) : []);
  const owes = $derived(
    rows.some((o) => o.suppliersOwed > 0 || o.suppliersOverdue > 0 || n(o.balance) !== 0),
  );
  const linked = $derived(rows.length > 0 && rows.every((o) => !!o.link));
  const filterOptions = $derived.by(() => {
    const outlets = query.data?.outlets ?? [];
    const count = (f: PuFilter) => visibleOutlets(outlets, f).length;
    return [
      { value: 'all', label: m.hq_pu_filter_all(), count: count('all') },
      { value: 'attention', label: m.hq_pu_filter_attention(), count: count('attention') },
      ...(outlets.some((o) => o.kind === 'warehouse')
        ? [{ value: 'warehouses', label: m.hq_pu_filter_warehouses(), count: count('warehouses') }]
        : []),
    ];
  });

  function outletSub(o: HqPurchasingOutlet): string | null {
    return (
      [
        o.kind === 'warehouse' ? m.hq_kind_warehouse() : null,
        o.awaitingApproval ? m.hq_pu_cell_to_approve({ count: String(o.awaitingApproval) }) : null,
        o.draftPos ? m.hq_pu_cell_drafts({ count: o.draftPos }) : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    );
  }
  function onOrderSub(o: HqPurchasingOutlet): string | null {
    if (!o.openPos) return null;
    return (
      [
        money ? m.hq_pu_cell_pos({ count: o.openPos }) : null,
        o.overduePos ? m.hq_pu_cell_late({ count: String(o.overduePos) }) : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    );
  }
  function toBillSub(o: HqPurchasingOutlet): string | null {
    if (!o.receiptsToBill) return null;
    const date = day(o.oldestReceiptToBill);
    return money
      ? m.hq_pu_cell_receipts({ count: o.receiptsToBill, date })
      : m.hq_pu_cell_since({ date });
  }
  const suppliersSub = (count: number) =>
    count && money ? m.hq_pu_cell_suppliers({ count }) : null;

  /** The table's columns: money for roles that see it, counts otherwise. */
  function outletColumns(money: boolean): ColumnDef<HqPurchasingOutlet>[] {
    return [
    textColumn<HqPurchasingOutlet>({
      id: 'name',
      header: m.hq_col_outlet(),
      value: (o) => o.name,
      sub: outletSub,
      primary: true,
    }),
    money
      ? moneyColumn<HqPurchasingOutlet>({
          id: 'onOrder',
          header: m.hq_pu_stat_on_order(),
          amount: (o) => o.openPoValue,
          currency: (o) => o.currency,
          sub: onOrderSub,
        })
      : countColumn<HqPurchasingOutlet>({
          id: 'onOrder',
          header: m.hq_pu_stat_open_pos(),
          count: (o) => o.openPos,
          sub: onOrderSub,
        }),
    money
      ? moneyColumn<HqPurchasingOutlet>({
          id: 'toBill',
          header: m.hq_pu_stat_to_bill(),
          amount: (o) => o.receiptsToBillValue,
          currency: (o) => o.currency,
          sub: toBillSub,
        })
      : countColumn<HqPurchasingOutlet>({
          id: 'toBill',
          header: m.hq_pu_stat_receipts(),
          count: (o) => o.receiptsToBill,
          sub: toBillSub,
        }),
    money
      ? moneyColumn<HqPurchasingOutlet>({
          id: 'owed',
          header: m.hq_pu_col_owed(),
          amount: (o) => o.balance,
          currency: (o) => o.currency,
          sub: (o) => suppliersSub(o.suppliersOwed),
        })
      : countColumn<HqPurchasingOutlet>({
          id: 'owed',
          header: m.hq_pu_col_suppliers_owed(),
          count: (o) => o.suppliersOwed,
        }),
    money
      ? moneyColumn<HqPurchasingOutlet>({
          id: 'overdue',
          header: m.hq_pu_col_overdue(),
          amount: (o) => o.overdue,
          currency: (o) => o.currency,
          sub: (o) => suppliersSub(o.suppliersOverdue),
          tone: (o) => (n(o.overdue) > 0 ? 'warning' : 'default'),
        })
      : countColumn<HqPurchasingOutlet>({
          id: 'overdue',
          header: m.hq_pu_stat_suppliers_overdue(),
          count: (o) => o.suppliersOverdue,
          tone: (o) => (o.suppliersOverdue > 0 ? 'warning' : 'default'),
        }),
    actionsColumn<HqPurchasingOutlet>({
      label: (o) => o.name,
      actions: outletActions,
    }),
  ];
  }

  const tableFor = (money: boolean) =>
    createDataTable<HqPurchasingOutlet>({
      get data() {
        return rows;
      },
      columns: outletColumns(money),
      getRowId: (o) => o.businessId,
      features: { sorting: true },
      initialState: { sorting: [{ id: 'owed', desc: true }] },
      state: {
        // No dead columns (archetypes §4): when no outlet owes anything,
        // Owed and Past due would be "—" on every row; the section says so.
        get columnVisibility() {
          return { owed: owes, overdue: owes };
        },
      },
    });
  // createDataTable reads its columns once, so each mode has its own model.
  const moneyModel = tableFor(true);
  const countsModel = tableFor(false);
  const model = $derived(money ? moneyModel : countsModel);

  // ── Split orders from the warehouse (RX-51) ───────────────────────────
  type CentralPo = HqPurchasing['centralPos'][number];
  const centralColumns: ColumnDef<CentralPo>[] = [
    {
      id: 'order',
      accessorKey: 'orderNumber',
      header: () => m.hq_cpo_col_order(),
      meta: { primary: true, label: m.hq_cpo_col_order() },
      cell: ({ row }) => renderSnippet(poCell, row.original),
    },
    {
      id: 'progress',
      header: () => m.hq_cpo_col_progress(),
      enableSorting: false,
      meta: { label: m.hq_cpo_col_progress() },
      cell: ({ row }) => renderSnippet(progressCell, row.original),
    },
    {
      id: 'expected',
      accessorFn: (po) => po.expectedDate ?? '',
      header: () => m.hq_cpo_col_expected(),
      meta: { numeric: true, label: m.hq_cpo_col_expected() },
      cell: ({ row }) => day(row.original.expectedDate) || '—',
    },
    {
      id: 'state',
      accessorKey: 'state',
      header: () => m.hq_cpo_col_state(),
      meta: { label: m.hq_cpo_col_state() },
      cell: ({ row }) => renderSnippet(stateCell, row.original),
    },
  ];
  const centralModel = createDataTable<CentralPo>({
    get data() {
      return query.data?.centralPos ?? [];
    },
    columns: centralColumns,
    getRowId: (po) => po.purchaseOrderId,
    features: { sorting: true },
  });
  const centralLinked = $derived((query.data?.centralPos ?? []).every((po) => !!po.link));
</script>

{#snippet poCell(po: CentralPo)}
  <Cell strong value={po.orderNumber} sub={po.supplierName ?? po.warehouseName} />
{/snippet}

{#snippet progressCell(po: CentralPo)}
  {@const ordered = Number(po.ordered) || 1}
  {@const sent = Number(po.dispatched)}
  {@const atWarehouse = Math.max(0, Number(po.received) - sent)}
  <div class="flex max-w-80 min-w-48 flex-col gap-1.5">
    <div aria-hidden="true" class="flex h-2 overflow-hidden rounded-full bg-muted">
      <span class="h-full bg-chart-1" style:width={`${(sent / ordered) * 100}%`}></span>
      <span class="hatch h-full text-chart-1" style:width={`${(atWarehouse / ordered) * 100}%`}
      ></span>
    </div>
    <span class="text-xs text-muted-foreground tabular-nums">
      {m.hq_cpo_progress({
        sent: trimQty(po.dispatched),
        ordered: trimQty(po.ordered),
        count: po.branches.length,
      })}{atWarehouse > 0
        ? ` · ${m.hq_cpo_at_warehouse({ count: trimQty(atWarehouse) })}`
        : ''}
    </span>
  </div>
{/snippet}

{#snippet stateCell(po: CentralPo)}
  {@const tone = allocationStateTone(po.state)}
  <StatusBadge
    tone={tone === 'outline' ? 'neutral' : tone}
    label={allocationStateLabel(po.state)}
  />
{/snippet}

{#snippet owedTile(d: HqPurchasing, c: HqPurchasingCurrency, k: PuCounts, lead: boolean)}
  {@const late = n(c.overdue) > 0}
  {#if lead || n(c.balance) !== 0}
    <Kpi
      emphasis={lead ? 'lead' : 'default'}
      label={m.hq_pu_stat_owed()}
      amount={c.balance}
      currency={c.currency}
      sub={late
        ? m.hq_pu_past_due_sub({ amount: short(c.overdue, c.currency), count: k.suppliersLate })
        : m.hq_pu_nothing_past_due()}
      subTone={late ? 'warning' : 'default'}
      action={late
        ? {
            href: actionHref(outletsIn(d, c.currency), (o) => n(o.overdue) > 0, '/inventory/payables'),
            label: m.hq_pu_open_payables(),
          }
        : null}
    >
      <BucketBar label={m.hq_pu_ageing_label()} buckets={ageingBuckets(c)} total={n(c.balance)} />
    </Kpi>
  {:else}
    <Kpi
      label={m.hq_pu_stat_owed()}
      value="0"
      quietLine={k.receipts ? m.hq_pu_nothing_owed_unbilled() : m.hq_pu_nothing_owed()}
    />
  {/if}
{/snippet}

{#snippet toBillTile(d: HqPurchasing, c: HqPurchasingCurrency, k: PuCounts, lead: boolean)}
  {#if lead || k.receipts > 0}
    <Kpi
      emphasis={lead ? 'lead' : 'default'}
      label={m.hq_pu_stat_to_bill()}
      amount={c.receiptsToBillValue}
      currency={c.currency}
      sub={receiptsSub(k, d.asOf)}
      subTone={receiptsLate(k, d.asOf) ? 'warning' : 'default'}
      action={k.receipts
        ? {
            href: actionHref(outletsIn(d, c.currency), (o) => o.receiptsToBill > 0, '/inventory/bills'),
            label: m.hq_pu_bill_receipts(),
          }
        : null}
    >
      <MiniBar label={m.hq_pu_receipts_by_age()} segments={receiptSegments(c, k)} />
    </Kpi>
  {/if}
{/snippet}

{#snippet onOrderTile(d: HqPurchasing, c: HqPurchasingCurrency, k: PuCounts, lead: boolean)}
  {#if lead || k.openPos > 0}
    <Kpi
      emphasis={lead ? 'lead' : 'default'}
      label={m.hq_pu_stat_on_order()}
      amount={c.openPoValue}
      currency={c.currency}
      sub={k.latePos
        ? m.hq_pu_pos_sub_late({ count: k.openPos, late: String(k.latePos) })
        : m.hq_pu_pos_sub({ count: k.openPos })}
      subTone={k.latePos ? 'warning' : 'default'}
      action={k.openPos
        ? {
            href: actionHref(outletsIn(d, c.currency), (o) => o.openPos > 0, '/inventory/purchase-orders'),
            label: m.hq_pu_open_pos(),
          }
        : null}
    >
      <MiniBar label={m.hq_pu_pos_by_state()} segments={poSegments(c, k)} />
    </Kpi>
  {/if}
{/snippet}

{#snippet moneySummary(d: HqPurchasing, c: HqPurchasingCurrency)}
  {@const outlets = outletsIn(d, c.currency)}
  {@const k = puCounts(outlets)}
  {@const first = leadOf(c)}
  <KpiGrid
    label={d.currencies.length > 1
      ? m.hq_pu_currency_summary({ currency: c.currency })
      : m.hq_pu_summary()}
  >
    {#snippet lead()}
      {#if first === 'owed'}
        {@render owedTile(d, c, k, true)}
      {:else if first === 'toBill'}
        {@render toBillTile(d, c, k, true)}
      {:else}
        {@render onOrderTile(d, c, k, true)}
      {/if}
    {/snippet}
    {#if first !== 'toBill'}{@render toBillTile(d, c, k, false)}{/if}
    {#if first !== 'onOrder'}{@render onOrderTile(d, c, k, false)}{/if}
    {#if n(c.advances) > 0}
      <Kpi
        label={m.hq_pu_stat_advances()}
        amount={c.advances}
        currency={c.currency}
        sub={n(c.advancesOver30Days) > 0
          ? m.hq_pu_adv_old({ amount: short(c.advancesOver30Days, c.currency) })
          : m.hq_pu_adv_recent()}
        subTone={n(c.advancesOver30Days) > 0 ? 'warning' : 'default'}
        action={{
          href: actionHref(outlets, (o) => n(o.advances) > 0, '/inventory/payables'),
          label: m.hq_pu_adv_action(),
        }}
      >
        <MiniBar label={m.hq_pu_adv_by_age()} segments={advanceSegments(c)} />
      </Kpi>
    {/if}
    {#if k.approvals}
      <Kpi
        label={m.hq_pu_stat_to_approve()}
        value={countText(k.approvals)}
        tone="warning"
        sub={approvalsSub(k)}
        action={{
          href: actionHref(outlets, (o) => o.awaitingApproval > 0, '/inventory/purchase-orders'),
          label: m.hq_pu_review(),
        }}
      />
    {:else}
      <Kpi label={m.hq_pu_stat_to_approve()} value="0" quietLine={m.hq_pu_nothing_to_approve()} />
    {/if}
    {#if first !== 'owed'}{@render owedTile(d, c, k, false)}{/if}
  </KpiGrid>
{/snippet}

{#snippet countsSummary(d: HqPurchasing)}
  {@const k = puCounts(d.outlets)}
  <KpiGrid label={m.hq_pu_summary()}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.hq_pu_stat_open_pos()}
        value={countText(k.openPos)}
        sub={k.latePos ? m.hq_pu_late_count({ count: k.latePos }) : m.hq_pu_none_late()}
        subTone={k.latePos ? 'warning' : 'default'}
      >
        <MiniBar label={m.hq_pu_pos_by_state()} segments={poSegments(null, k)} />
      </Kpi>
    {/snippet}
    <Kpi
      label={m.hq_pu_stat_receipts()}
      value={countText(k.receipts)}
      sub={receiptsSub(k, d.asOf)}
      subTone={receiptsLate(k, d.asOf) ? 'warning' : 'default'}
    >
      <MiniBar label={m.hq_pu_receipts_by_age()} segments={receiptSegments(null, k)} />
    </Kpi>
    {#if k.suppliersLate}
      <Kpi
        label={m.hq_pu_stat_suppliers_overdue()}
        value={countText(k.suppliersLate)}
        tone="warning"
        sub={m.hq_pu_late_at({ count: k.outletsLate })}
      />
    {:else}
      <Kpi label={m.hq_pu_stat_suppliers_overdue()} value="0" quietLine={m.hq_pu_nothing_late()} />
    {/if}
    {#if k.approvals}
      <Kpi
        label={m.hq_pu_waiting_owner()}
        value={countText(k.approvals)}
        tone="warning"
        sub={m.hq_pu_owner_approves()}
      />
    {:else}
      <Kpi label={m.hq_pu_waiting_owner()} value="0" quietLine={m.hq_pu_nothing_waiting()} />
    {/if}
  </KpiGrid>
{/snippet}

{#snippet outletSection(d: HqPurchasing)}
  {@const idle = d.outlets.filter(isQuiet)}
  <Section
    id="by-outlet"
    title={m.hq_by_outlet()}
    count={rows.length}
    description={!owes && rows.length
      ? m.hq_pu_table_note_unbilled()
      : d.money
        ? m.hq_pu_table_note()
        : undefined}
  >
    {#snippet actions()}
      {#if filterOptions.length > 1}
        <SegmentedControl
          aria-label={m.hq_pu_filter_label()}
          value={filter}
          options={filterOptions}
          onValueChange={(v) => (filter = v as PuFilter)}
        />
      {/if}
    {/snippet}
    {#if rows.length === 0}
      <PageEmpty
        kind="filtered"
        title={filter === 'warehouses' ? m.hq_pu_none_warehouse() : m.hq_pu_none_attention()}
        description={m.hq_pu_none_attention_body()}
        onClear={() => (filter = 'all')}
      />
    {:else}
      <div data-testid="hq-purchasing-table">
        <DataTable
          {model}
          label={m.hq_pu_outlets_table()}
          stickyFirstColumn
          rowHref={linked
            ? (o) => outletHref(o.link, '/inventory/purchase-orders') ?? ''
            : undefined}
          rowLabel={(o) => o.name}
        />
      </div>
    {/if}
    {#snippet footnote()}
      {#if idle.length && filter === 'all'}
        <p data-testid="hq-purchasing-folded">
          {m.hq_pu_nothing_open({
            count: idle.length,
            names: namesText(
              idle.map((o) => shortName(o.name)),
              8,
            ),
          })}
        </p>
      {/if}
      {#if d.consoleOnly.length}
        <p class="mt-1" data-testid="hq-console-only">
          {m.hq_pu_console_note({
            count: d.consoleOnly.length,
            names: namesText(d.consoleOnly.map((o) => o.name)),
          })}
        </p>
      {/if}
      {#if d.notCovered.length}
        <p class="mt-1" data-testid="hq-not-covered">
          {notIncludedText(d.notCovered)}
          {#if owner}
            <a
              href={PLANS_HREF}
              class="font-medium text-primary underline-offset-4 hover:underline"
              >{m.hq_compare_plans()}</a
            >
          {/if}
        </p>
      {/if}
    {/snippet}
  </Section>
{/snippet}

{#snippet centralSection(d: HqPurchasing)}
  <Section
    id="central"
    title={m.hq_cpo_split_title()}
    count={d.centralPos.length || null}
    description={m.hq_cpo_lead()}
  >
    {#if d.centralPos.length === 0}
      <PageEmpty kind="filtered" icon="transfer" title={m.hq_cpo_none()} />
    {:else}
      <div data-testid="hq-central-pos">
        <DataTable
          model={centralModel}
          label={m.hq_cpo_table()}
          stickyFirstColumn
          rowHref={centralLinked
            ? (po) =>
                outletHref(po.link, `/inventory/purchase-orders/${po.purchaseOrderId}`) ?? ''
            : undefined}
          rowLabel={(po) => m.hq_cpo_open_named({ number: po.orderNumber })}
        />
      </div>
    {/if}
  </Section>
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_purchasing(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_purchasing()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_pu_title()} description={m.hq_pu_lead()}>
      {#snippet meta()}
        <span class="flex flex-wrap items-center gap-x-1.5" data-testid="hq-meta">
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        </span>
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_pu_noun()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_pu_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.hq_pu_stat_owed()} value="" loading />
            {/snippet}
            <Kpi label={m.hq_pu_stat_to_bill()} value="" loading />
            <Kpi label={m.hq_pu_stat_on_order()} value="" loading />
            <Kpi label={m.hq_pu_stat_to_approve()} value="" loading />
            <Kpi label={m.hq_pu_stat_advances()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_by_outlet()} loading>
            <TableSkeleton
              columns={[
                { label: m.hq_col_outlet() },
                { label: m.hq_pu_stat_on_order(), numeric: true },
                { label: m.hq_pu_stat_to_bill(), numeric: true },
                { label: m.hq_pu_col_owed(), numeric: true },
                { label: m.hq_pu_col_overdue(), numeric: true },
              ]}
              rows={4}
              subLine
            />
          </Section>
        </div>
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="store"
          title={m.hq_no_outlets_yet()}
          description={owner ? m.hq_no_outlets_owner() : m.hq_no_outlets_member()}
        />
      {/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10" data-testid="hq-purchasing">
          {#if isFirstRun(d)}
            {@const wh = d.outlets.find((o) => o.kind === 'warehouse' && o.link)}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="receipts"
              title={m.hq_pu_first_title()}
              description={m.hq_pu_first_body()}
              action={wh
                ? {
                    label: m.hq_pu_first_action({ name: wh.name }),
                    href: outletHref(wh.link, '/inventory/purchase-orders/new') ?? '',
                    icon: 'plus',
                  }
                : null}
            >
              {#snippet preview()}
                <div class="flex flex-col gap-4 rounded-2xl border border-dashed p-6">
                  <span class="hatch block h-10 w-40 rounded-md text-border"></span>
                  <div class="flex h-3 gap-[3px]">
                    <span class="hatch block h-full flex-[5] rounded-[3px] text-border"></span>
                    <span class="block h-full flex-[2] rounded-[3px] bg-border"></span>
                    <span class="block h-full flex-1 rounded-[3px] bg-border/70"></span>
                  </div>
                  {#each [0, 1, 2] as i (i)}
                    <div class="flex items-center justify-between border-t border-dashed pt-3">
                      <span class="block h-3 w-28 rounded bg-border/70"></span>
                      <span class="block h-3 w-16 rounded bg-border/70"></span>
                    </div>
                  {/each}
                </div>
              {/snippet}
            </PageEmpty>
          {:else}
            {#if d.money}
              {#each d.currencies as c (c.currency)}
                {@render moneySummary(d, c)}
              {/each}
            {:else}
              {@render countsSummary(d)}
              <PageEmpty
                kind="restricted"
                level={2}
                title={m.hq_pu_restricted_title()}
                description={m.hq_pu_restricted_body()}
              />
            {/if}
            {#if d.outlets.length}{@render outletSection(d)}{/if}
            {#if d.centralPos.length > 0 || d.outlets.some((o) => o.kind === 'warehouse')}
              {@render centralSection(d)}
            {/if}
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}
