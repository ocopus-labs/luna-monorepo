<script lang="ts">
  import {
    fetchReturns,
    returnsKeys,
    toPresentedError,
    type ReturnSettlement,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    Input,
    PageEmpty,
    Section,
    SegmentedControl,
    createDataTable,
    moneyColumn,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { getWorkspace } from '$lib/orders/workspace';
  import { dateTimeLabel } from '$lib/orders/format';
  import ReturnSheet from '$lib/returns/ReturnSheet.svelte';
  import {
    SETTLEMENT_FILTERS,
    apiMoney,
    lineName,
    settlementLabel,
    settlementTone,
    shortCreditId,
  } from '$lib/returns/format';

  /**
   * Orders › Returns (ORD-4/5, MANAGER+): the latest returns, newest first,
   * filtered on the server by how they were settled and here by bill,
   * invoice or credit note number. "New return" finds a bill by its invoice
   * number. Each row opens the return. UI-4d: one shared table (the bill,
   * what came back, how it was settled, the amount), its own loading, error
   * and empty states.
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  let settlement = $state<ReturnSettlement | 'all'>('all');
  let search = $state('');
  let sheetOpen = $state(false);

  const list = createQuery(() => ({
    queryKey: returnsKeys.list(o.businessId, undefined, settlement === 'all' ? null : settlement),
    queryFn: () =>
      fetchReturns(w.client, o.businessId, undefined, {
        settlement: settlement === 'all' ? null : settlement,
        limit: 100,
      }),
    enabled: o.access.returnsRead,
    staleTime: 0,
  }));

  const rows = $derived.by(() => {
    const q = search.trim().toUpperCase();
    const all = list.data ?? [];
    if (!q) return all;
    return all.filter((r) =>
      [
        r.orderNumber,
        r.invoiceNumber,
        r.id,
        shortCreditId(r.id),
        ...r.refunds.map((x) => x.creditNoteNumber),
        ...r.lines.map((l) => l.name),
      ].some((v) => (v ?? '').toUpperCase().includes(q)),
    );
  });
  const filterLabel = (f: ReturnSettlement | 'all') =>
    f === 'all' ? m.common_all() : settlementLabel(f);
  type Row = NonNullable<typeof list.data>[number];
  const filtered = $derived(!!search.trim() || settlement !== 'all');
  const columns: ColumnDef<Row>[] = [
    textColumn<Row>({
      id: 'bill',
      header: m.orders_u4_ret_col_bill(),
      value: (r) => r.invoiceNumber ?? r.orderNumber ?? '—',
      sub: (r) => dateTimeLabel(r.createdAt, o.timezone),
      primary: true,
      def: { enableSorting: false, size: 200 },
    }),
    textColumn<Row>({
      id: 'what',
      header: m.orders_u4_ret_col_what(),
      value: (r) => r.lines.map((l) => lineName(l.name)).join(', '),
      sub: (r) => m.orders_ret_units({ count: r.lines.reduce((n, l) => n + l.quantity, 0) }),
      def: { enableSorting: false, meta: { cellClass: 'max-w-80' } },
    }),
    textColumn<Row>({
      id: 'settled',
      header: m.orders_u4_ret_col_settled(),
      value: (r) => settlementLabel(r.settlement),
      sub: (r) =>
        r.creditBalance && Number(r.creditBalance) > 0
          ? m.orders_ret_credit_left({ amount: apiMoney(r.creditBalance, r.currency) })
          : null,
      def: { enableSorting: false },
    }),
    moneyColumn<Row>({
      id: 'amount',
      header: m.orders_u4_ret_col_amount(),
      amount: (r) => r.totalValue,
      currency: (r) => r.currency,
      def: { enableSorting: false },
    }),
  ];
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (r) => r.id,
    mode: 'client',
  });
</script>

<svelte:head><title>{m.orders_ret_page_title({ business: o.businessName })}</title></svelte:head>

{#if !o.access.returnsRead}
  <PageEmpty
    kind="restricted"
    title={m.orders_ret_forbidden_title()}
    description={m.orders_ret_forbidden_body()}
  />
{:else}
  <div data-returns-list>
    <Section title={m.orders_tab_returns()} count={list.data ? rows.length : null} id="returns">
      {#snippet actions()}
        {#if o.access.returns}
          <Button onclick={() => (sheetOpen = true)} data-new-return>
            <Icon name="refund" />{m.orders_ret_new()}
          </Button>
        {/if}
      {/snippet}
      {#if filtered || (list.data?.length ?? 0) > 0}
        <div class="mb-4 flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label={m.orders_ret_filter()}
            value={settlement}
            onValueChange={(v) => (settlement = v as ReturnSettlement | 'all')}
            options={SETTLEMENT_FILTERS.map((f) => ({ value: f, label: filterLabel(f) }))}
          />
          <div class="relative min-w-56 flex-1 sm:max-w-72">
            <Icon
              name="search"
              class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              bind:value={search}
              type="search"
              aria-label={m.orders_ret_search()}
              placeholder={m.orders_ret_search()}
              autocomplete="off"
              class="h-11 w-full pl-9"
            />
          </div>
        </div>
      {/if}
      <DataTable
        {model}
        label={m.orders_tab_returns()}
        status={list.isPending
          ? 'loading'
          : list.isError && !list.data
            ? 'error'
            : rows.length === 0
              ? 'empty'
              : 'data'}
        errorMessage={list.isError ? toPresentedError(list.error).message : undefined}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        rowHref={(r) => `${o.tenant}/orders/returns/${r.id}`}
        rowLabel={(r) => r.invoiceNumber ?? r.orderNumber ?? m.orders_tab_returns()}
        stickyFirstColumn
        skeletonRows={6}
      >
        {#snippet empty()}
          {#if filtered}
            <PageEmpty
              kind="filtered"
              title={m.orders_ret_empty_filtered()}
              onClear={() => {
                search = '';
                settlement = 'all';
              }}
            />
          {:else}
            <PageEmpty
              kind="first-run"
              icon="refund"
              title={m.orders_ret_empty_title()}
              description={m.orders_ret_empty_body()}
            />
          {/if}
        {/snippet}
      </DataTable>
      {#snippet footnote()}
        {#if (list.data?.length ?? 0) >= 100}{m.orders_ret_latest_only()}{/if}
      {/snippet}
    </Section>
  </div>

  {#if o.access.returns}
    <ReturnSheet
      bind:open={sheetOpen}
      businessId={o.businessId}
      businessName={o.businessName}
      client={w.client}
      tenant={o.tenant}
      timezone={o.timezone}
      canSell={o.access.tillSale}
      onDone={() => void list.refetch()}
    />
  {/if}
{/if}
