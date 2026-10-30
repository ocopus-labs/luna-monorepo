<script lang="ts">
  import {
    fetchPayables,
    formatDateKey,
    purchasingKeys,
    toSectionState,
    type Payables,
    type SupplierPayable,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    BucketBar,
    Button,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    actionsColumn,
    chartToneClass,
    cn,
    createDataTable,
    moneyColumn,
    moneyText,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type ColumnDef,
    type MiniSegment,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    AGEING_BUCKETS,
    PAYABLE_FILTERS,
    absMoney,
    ageingBucketLabel,
    isNegative,
    isZero,
    type PayableFilterId,
  } from '$lib/inventory/payables';
  import { ageingBuckets, daysAgo, toBillSegments } from '$lib/inventory/purchasing-figures';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Payables (RX-07; UI-4c Report): "How much do we owe, to whom, and how
   * late?" The lead is what is owed with its ageing as one bar; beside it
   * the goods received but not billed yet (they will be owed once their
   * bills are in, so a DC that only received goods never reads "Nothing
   * owed" without being told why) and credits to use. Then each supplier
   * on the shared `DataTable`: owed, past due, the ageing as a row bar and
   * credits, with Record payment and the statement in the row menu. Money
   * is in the business currency (bills carry none); every figure is the
   * server's. Search and the filter live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const filter = $derived<PayableFilterId>(
    PAYABLE_FILTERS.find((f) => f.id === params.get('filter'))?.id ?? 'all',
  );
  const q = $derived(view.globalFilter);
  const filters = $derived({
    filter,
    ...(q ? { q } : {}),
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const payables = createQuery(() => ({
    queryKey: purchasingKeys.payables(p?.businessId ?? '', filters),
    queryFn: () => fetchPayables(client, p!.businessId, filters),
    enabled: !!p && !!access?.payables,
    placeholderData: (prev: Payables | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const filtered = $derived(filter !== 'all' || !!q);
  const section = $derived(
    toSectionState(payables, {
      isEmpty: (d) => d.suppliers.length === 0 && !filtered && !d.toBill,
    }),
  );
  const d = $derived(payables.data);
  const totals = $derived(d?.totals[0] ?? null);
  const toBill = $derived(d?.toBill ?? null);
  const cur = $derived(totals?.currency ?? toBill?.currency ?? p?.currency ?? 'INR');
  const short = (v: string | null | undefined) => moneyText(v ?? '0', cur)?.short ?? '';
  const day = (key: string | null | undefined) => (key ? formatDateKey(key) : '');
  const owes = $derived(!!totals && !isZero(totals.balance));
  const late = $derived(!!totals && !isZero(totals.overdue));
  const firstRun = $derived(payables.isSuccess && !filtered && !totals && !toBill);
  const toBillOld = $derived(!!toBill && daysAgo(d?.asOf, toBill.oldest) > 30);
  const toBillSub = $derived(
    toBill
      ? toBillOld
        ? m.inv_u4_pay_to_bill_sub_old({
            count: toBill.receipts,
            date: day(toBill.oldest),
            days: String(daysAgo(d?.asOf, toBill.oldest)),
          })
        : m.inv_u4_pay_to_bill_sub({ count: toBill.receipts, date: day(toBill.oldest) })
      : null,
  );
  const billHref = $derived(p ? `${p.tenant}/inventory/bills/new` : '');
  const payHref = $derived(p ? `${p.tenant}/inventory/payables/pay` : '');
  const paymentsHref = $derived(p ? `${p.tenant}/inventory/payables/payments` : '');
  const supplierHref = (r: SupplierPayable) => `${p!.tenant}/inventory/payables/${r.supplier.id}`;

  function setFilter(next: string) {
    const url = new URL(page.url);
    if (next && next !== 'all') url.searchParams.set('filter', next);
    else url.searchParams.delete('filter');
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  function clearFilters() {
    const url = new URL(page.url);
    for (const k of ['q', 'filter', 'page']) url.searchParams.delete(k);
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  // ── The supplier table ────────────────────────────────────────────────
  const rows = $derived(d?.suppliers ?? []);
  const anyCredit = $derived(rows.some((r) => !isZero(r.credit)));
  const anyLate = $derived(rows.some((r) => !isZero(r.overdue)));

  function supplierSub(r: SupplierPayable): string | null {
    if (r.oldestDue && !isZero(r.overdue))
      return m.inv_u4_pay_oldest_due({ date: day(r.oldestDue) });
    if (r.supplier.creditDays) return m.inv_pay_credit_days({ days: r.supplier.creditDays });
    return null;
  }
  /** The row's ageing, not yet due hatched, as the lead's bar. */
  function rowSegments(r: SupplierPayable): MiniSegment[] {
    return ageingBuckets({ ageing: r.ageing, currency: cur }).map((b) => ({
      id: b.id,
      label: b.label,
      value: b.value,
      display: b.display,
      tone: b.tone,
      hatched: b.hatched,
    }));
  }
  function worstBucket(r: SupplierPayable): string | null {
    const past = AGEING_BUCKETS.filter((b) => b !== 'not_due' && !isZero(r.ageing[b]));
    const worst = past[past.length - 1];
    return worst
      ? ageingBucketLabel(worst)
      : isZero(r.ageing.not_due)
        ? null
        : m.inv_pay_bucket_not_due();
  }

  const columns: ColumnDef<SupplierPayable>[] = [
    textColumn<SupplierPayable>({
      id: 'supplier',
      header: m.inv_supplier(),
      primary: true,
      value: (r) => r.supplier.name,
      sub: supplierSub,
      def: { size: 240, enableSorting: false },
    }),
    moneyColumn<SupplierPayable>({
      id: 'balance',
      header: m.inv_u4_pay_col_owed(),
      amount: (r) => (isNegative(r.balance) ? null : r.balance),
      currency: () => cur,
      sub: (r) =>
        isNegative(r.balance) ? m.inv_pay_credit_of({ amount: short(absMoney(r.balance)) }) : null,
      def: { enableSorting: false },
    }),
    moneyColumn<SupplierPayable>({
      id: 'overdue',
      header: m.inv_u4_pay_col_past_due(),
      amount: (r) => r.overdue,
      currency: () => cur,
      tone: (r) => (isZero(r.overdue) ? 'default' : 'warning'),
      def: { enableSorting: false },
    }),
    {
      id: 'age',
      header: () => m.inv_u4_pay_col_age(),
      enableSorting: false,
      meta: { label: m.inv_u4_pay_col_age() },
      size: 200,
      cell: ({ row }) => renderSnippet(ageCell, row.original),
    },
    moneyColumn<SupplierPayable>({
      id: 'credit',
      header: m.inv_u4_pay_col_credit(),
      amount: (r) => r.credit,
      currency: () => cur,
      def: { enableSorting: false },
    }),
    actionsColumn<SupplierPayable>({
      label: (r) => r.supplier.name,
      actions: (r) => [
        { label: m.inv_u4_pay_open_statement(), href: supplierHref(r), icon: 'note' },
        ...(access?.recordPayment && !isNegative(r.balance) && !isZero(r.balance)
          ? [
              {
                label: m.inv_pay_record(),
                href: `${payHref}?supplier=${r.supplier.id}`,
                icon: 'payments' as const,
              },
            ]
          : []),
      ],
    }),
  ];

  const model = createDataTable<SupplierPayable>({
    get data() {
      return rows;
    },
    get rowCount() {
      return d?.total ?? 0;
    },
    columns,
    getRowId: (r) => r.supplier.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.inv_pay_search_placeholder() },
      pagination: { pageSizes: [25, 50, 100] },
    },
    state: {
      get globalFilter() {
        return view.globalFilter;
      },
      get pagination() {
        return view.pagination;
      },
      // No dead columns (archetypes §4).
      get columnVisibility() {
        return { credit: anyCredit, overdue: anyLate };
      },
    },
    onStateChange: (next, previous) => {
      const reset = next.globalFilter !== previous.globalFilter;
      const search = tableStateToSearchParams(
        { ...next, pagination: reset ? { ...next.pagination, pageIndex: 0 } : next.pagination },
        URL_STATE,
        page.url.searchParams,
      );
      void goto(`?${search}`, { keepFocus: true, noScroll: true, replaceState: reset });
    },
  });
  const tableStatus = $derived(
    section.status === 'loading' ? 'loading' : section.status === 'error' ? 'error' : 'data',
  );
  const filterOptions = $derived(PAYABLE_FILTERS.map((f) => ({ value: f.id, label: f.label() })));
  const noMatchTitle = $derived(
    q
      ? m.inv_u4_pay_no_match_q({ q })
      : m.inv_u4_pay_no_match_filter({
          filter: filterOptions.find((f) => f.value === filter)?.label ?? '',
        }),
  );
</script>

{#snippet ageCell(r: SupplierPayable)}
  {@const segs = rowSegments(r).filter((s) => s.value > 0)}
  {@const worst = worstBucket(r)}
  {#if segs.length}
    <span
      class="flex min-w-36 flex-col gap-1.5"
      aria-label={m.inv_u4_pay_age_aria({ supplier: r.supplier.name })}
    >
      <span aria-hidden="true" class="flex h-1.5 w-full gap-[2px] overflow-hidden rounded-full">
        {#each segs as s (s.id)}
          <span
            class={cn(
              'block h-full min-w-1',
              chartToneClass(s.tone),
              s.hatched ? 'bg-current/25 hatch' : 'bg-current',
            )}
            style:flex-grow={s.value}
            style:flex-basis="0"
          ></span>
        {/each}
      </span>
      {#if worst}
        <span class="text-xs text-muted-foreground">{worst}</span>
      {/if}
      <span class="sr-only">{segs.map((s) => `${s.label} ${s.display}`).join(', ')}</span>
    </span>
  {/if}
{/snippet}

<svelte:head
  ><title>{m.inv_tab_payables()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.payables}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_payables()} description={m.inv_pay_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="payables" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_pay_forbidden_title()}
      forbiddenBody={m.inv_pay_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_payables()} description={m.inv_pay_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="payables" />{/snippet}
      {#snippet actions()}
        {#if access.vendorPayments}
          <Button variant="outline" href={paymentsHref}>{m.inv_pay_payments()}</Button>
        {/if}
        {#if access.recordPayment && owes}
          <Button href={payHref}><Icon name="plus" size={16} />{m.inv_pay_record()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    {#if firstRun}
      <PageEmpty
        kind="first-run"
        icon="receipts"
        title={m.inv_pay_empty_title()}
        description={m.inv_u4_pay_first_run()}
        action={access.enterBill
          ? { label: m.inv_u4_enter_bill(), href: billHref, icon: 'plus' }
          : null}
      />
    {:else}
      {#if !filtered}
        <KpiGrid
          label={m.inv_pay_totals_heading()}
          loading={payables.isPending}
          error={payables.isError && !d
            ? {
                message: m.inv_u4_pay_error(),
                onRetry: () => payables.refetch(),
                retrying: payables.isFetching,
              }
            : null}
        >
          {#snippet lead()}
            {#if totals && owes}
              <Kpi
                emphasis="lead"
                label={m.inv_pay_total_owed()}
                amount={totals.balance}
                currency={cur}
                sub={late
                  ? m.inv_u4_pay_past_due_sub({
                      amount: short(totals.overdue),
                      count: totals.suppliersOverdue,
                    })
                  : m.inv_u4_pay_nothing_past_due()}
                subTone={late ? 'warning' : 'default'}
                action={late
                  ? { href: `?filter=overdue`, label: m.inv_u4_pay_see_past_due() }
                  : null}
              >
                <BucketBar
                  label={m.inv_u4_pay_ageing_label()}
                  buckets={ageingBuckets(totals)}
                  total={Number(totals.balance)}
                />
              </Kpi>
            {:else if toBill}
              <!-- Nothing owed yet: the goods waiting for bills lead (never ₹0). -->
              <Kpi
                emphasis="lead"
                label={m.inv_u4_pay_to_bill()}
                amount={toBill.value}
                currency={cur}
                sub={toBillSub}
                subTone={toBillOld ? 'warning' : 'default'}
                action={access.enterBill ? { href: billHref, label: m.inv_u4_enter_bills() } : null}
              >
                <MiniBar label={m.inv_u4_pay_to_bill_by_age()} segments={toBillSegments(toBill)} />
              </Kpi>
            {/if}
          {/snippet}
          {#if totals && owes && toBill}
            <Kpi
              label={m.inv_u4_pay_to_bill()}
              amount={toBill.value}
              currency={cur}
              sub={toBillSub}
              subTone={toBillOld ? 'warning' : 'default'}
              action={access.enterBill ? { href: billHref, label: m.inv_u4_enter_bills() } : null}
            >
              <MiniBar label={m.inv_u4_pay_to_bill_by_age()} segments={toBillSegments(toBill)} />
            </Kpi>
          {/if}
          {#if totals && !isZero(totals.credit)}
            <Kpi
              label={m.inv_pay_credits()}
              amount={totals.credit}
              currency={cur}
              sub={m.inv_u4_pay_credit_sub()}
              action={access.recordPayment
                ? { href: `?filter=credit`, label: m.inv_u4_pay_see_credits() }
                : null}
            />
          {/if}
          {#if !owes && toBill}
            <Kpi
              label={m.inv_pay_total_owed()}
              value="0"
              quietLine={m.inv_u4_pay_nothing_owed_unbilled()}
            />
          {/if}
        </KpiGrid>
      {/if}

      <Section
        title={m.inv_u4_pay_by_supplier()}
        count={d?.total ?? undefined}
        description={m.inv_u4_pay_by_supplier_desc()}
      >
        <DataTable
          {model}
          label={m.inv_pay_caption()}
          status={tableStatus}
          errorMessage={m.inv_u4_pay_error()}
          onRetry={() => payables.refetch()}
          retrying={payables.isFetching}
          rowHref={supplierHref}
          rowLabel={(r) => r.supplier.name}
          stickyFirstColumn
          skeletonRows={5}
        >
          {#snippet toolbarEnd()}
            <SegmentedControl
              size="touch"
              aria-label={m.inv_pay_filter()}
              value={filter}
              onValueChange={setFilter}
              options={filterOptions}
            />
          {/snippet}
          {#snippet noResults()}
            {#if filtered}
              <PageEmpty kind="filtered" title={noMatchTitle} onClear={clearFilters} />
            {:else}
              <p class="py-6 text-sm text-muted-foreground">{m.inv_u4_pay_no_suppliers_owed()}</p>
            {/if}
          {/snippet}
        </DataTable>
        {#snippet footnote()}
          {#if d}{m.inv_pay_as_of({ date: day(d.asOf) })}{/if}
        {/snippet}
      </Section>
    {/if}
  </div>
{/if}
