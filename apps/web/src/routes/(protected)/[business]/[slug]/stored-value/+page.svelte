<script lang="ts">
  import {
    fetchGiftVouchers,
    fetchStoredValueSummary,
    fetchWallets,
    formatDateKey,
    formatDateTime,
    invalidateStoredValue,
    storedValueKeys,
    toSectionState,
    type GiftVoucher,
    type GiftVoucherListFilters,
    type WalletListItem,
    dateKey,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    PageTabs,
    Select,
    cellMoneyText,
    createDataTable,
    moneyColumn,
    moneyText,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type ColumnDef,
    type TableState,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { MiniDonut } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { offlineState } from '$lib/offline/status.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import IssueVoucherDialog from '$lib/stored-value/IssueVoucherDialog.svelte';
  import VoucherDetailSheet from '$lib/stored-value/VoucherDetailSheet.svelte';
  import { voucherStatusLabel, voucherValidUntil } from '$lib/stored-value/format';
  import type { PageProps } from './$types';

  /**
   * Finance › Gift vouchers (RX-48; UI-4c Report): what the business owes
   * in stored value (unspent gift vouchers + customers' store credit, both
   * liabilities in the books until spent; no GST until then). The lead is
   * that total with its split as a ring; nothing sold yet is one first-run
   * state, never a row of ₹0. Then the vouchers (status only when it isn't
   * "active", balance, expiry; a row opens the voucher) or the customers
   * with store credit, both on the shared server `DataTable`. MANAGER+ and
   * the accountant. Tab, status, search, page and the open voucher live in
   * the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.storedValue);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE: TableUrlOptions = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const tab = $derived(params.get('tab') === 'wallets' ? 'wallets' : 'vouchers');
  const STATUSES = ['all', 'active', 'expired', 'voided', 'replaced'] as const;
  const status = $derived(
    (STATUSES as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as (typeof STATUSES)[number])
      : 'all',
  );
  const q = $derived(view.globalFilter ?? '');
  const offset = $derived(view.pagination.pageIndex * PAGE_SIZE);
  const filters = $derived<GiftVoucherListFilters>({
    ...(status !== 'all' ? { status } : {}),
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset,
  });

  const summary = createQuery(() => ({
    queryKey: storedValueKeys.summary(p?.businessId ?? ''),
    queryFn: () => fetchStoredValueSummary(client, p!.businessId),
    enabled: !!p && !!access?.read,
  }));
  const vouchers = createQuery(() => ({
    queryKey: storedValueKeys.vouchers(p?.businessId ?? '', filters),
    queryFn: () => fetchGiftVouchers(client, p!.businessId, filters),
    enabled: !!p && !!access?.read && tab === 'vouchers',
    placeholderData: (prev: Awaited<ReturnType<typeof fetchGiftVouchers>> | undefined) => prev,
  }));
  const walletPage = $derived({ limit: PAGE_SIZE, offset });
  const wallets = createQuery(() => ({
    queryKey: storedValueKeys.wallets(p?.businessId ?? '', walletPage),
    queryFn: () => fetchWallets(client, p!.businessId, walletPage),
    enabled: !!p && !!access?.read && tab === 'wallets',
    placeholderData: (prev: Awaited<ReturnType<typeof fetchWallets>> | undefined) => prev,
  }));

  const filtered = $derived(status !== 'all' || !!q);
  const voucherSection = $derived(
    toSectionState(vouchers, { isEmpty: (d) => d.vouchers.length === 0 && !filtered }),
  );
  const walletSection = $derived(
    toSectionState(wallets, { isEmpty: (d) => d.wallets.length === 0 }),
  );
  const s = $derived(summary.data ?? null);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');
  const money = (v: string | null | undefined) =>
    v == null ? '—' : (cellMoneyText(v, cur)?.short ?? '—');
  /** Nothing owed and nothing ever sold: one first run instead of ₹0 tiles. */
  const nothingYet = $derived(
    !!s &&
      Number(s.totalLiability) === 0 &&
      s.vouchersOutstanding === 0 &&
      ((tab === 'vouchers' && voucherSection.status === 'empty') ||
        (tab === 'wallets' && walletSection.status === 'empty')),
  );
  const split = $derived(
    s
      ? [
          {
            id: 'vouchers',
            label: m.finance_sv_voucher_liability(),
            value: Number(s.voucherLiability),
            display: moneyText(s.voucherLiability, cur)?.short ?? '',
          },
          {
            id: 'wallets',
            label: m.finance_sv_wallet_liability(),
            value: Number(s.walletLiability),
            display: moneyText(s.walletLiability, cur)?.short ?? '',
          },
        ].filter((x) => x.value > 0)
      : [],
  );

  function href(patch: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(patch)) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
    if (!('page' in patch)) url.searchParams.delete('page');
    return `${url.pathname}${url.search}`;
  }
  function setParam(key: string, value: string) {
    void goto(href({ [key]: value && !(key === 'status' && value === 'all') ? value : null }), {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  function clearFilters() {
    void goto(href({ q: null, status: null }), { replaceState: true, keepFocus: true });
  }

  const tabsList = $derived([
    {
      href: href({ tab: null, status: null, q: null, voucher: null }),
      label: m.finance_sv_tab_vouchers(),
      current: tab === 'vouchers',
    },
    {
      href: href({ tab: 'wallets', status: null, q: null, voucher: null }),
      label: m.finance_sv_tab_wallets(),
      current: tab === 'wallets',
    },
  ]);
  const statusOptions = $derived(
    STATUSES.map((st) => ({
      value: st,
      label: st === 'all' ? m.common_all() : voucherStatusLabel(st),
    })),
  );

  let issueOpen = $state(false);
  // The open voucher lives in the URL (`?voucher=<id>`): a row is a link.
  const detailId = $derived(params.get('voucher'));
  const detailOpen = $derived(!!detailId);
  const voucherHref = (v: GiftVoucher) => href({ voucher: v.id, page: params.get('page') });

  const onState = (next: TableState, previous: TableState) => {
    const reset = next.globalFilter !== previous.globalFilter;
    const qs = tableStateToSearchParams(
      { ...next, pagination: reset ? { ...next.pagination, pageIndex: 0 } : next.pagination },
      URL_STATE,
      page.url.searchParams,
    );
    void goto(`?${qs}`, { keepFocus: true, noScroll: true, replaceState: reset });
  };

  const voucherColumns: ColumnDef<GiftVoucher>[] = [
    textColumn<GiftVoucher>({
      id: 'voucher',
      header: m.finance_sv_col_voucher(),
      value: (v) => v.number,
      sub: (v) =>
        m.finance_ui_sv_sold_on({ date: formatDateTime(v.issuedAt, { timeZone: p?.timezone }) }),
      tag: (v) => (v.status === 'active' ? null : voucherStatusLabel(v.status)),
      primary: true,
      def: { enableSorting: false, size: 280 },
    }),
    moneyColumn<GiftVoucher>({
      id: 'value',
      header: m.finance_sv_col_value(),
      amount: (v) => v.faceValue,
      currency: () => cur,
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
    moneyColumn<GiftVoucher>({
      id: 'balance',
      header: m.finance_sv_col_balance(),
      amount: (v) => v.balance,
      currency: () => cur,
      def: { enableSorting: false },
    }),
    textColumn<GiftVoucher>({
      id: 'expires',
      header: m.finance_sv_col_expires(),
      value: (v) =>
        v.expiresAt ? voucherValidUntil(v.expiresAt, p?.timezone ?? '') : m.finance_sv_no_expiry(),
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
  ];
  const voucherModel = createDataTable<GiftVoucher>({
    get data() {
      return vouchers.data?.vouchers ?? [];
    },
    get rowCount() {
      return vouchers.data?.total ?? 0;
    },
    columns: voucherColumns,
    getRowId: (v) => v.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.finance_ui_sv_search() },
      pagination: { pageSizes: [PAGE_SIZE] },
    },
    state: {
      get globalFilter() {
        return view.globalFilter;
      },
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: onState,
  });

  const walletColumns: ColumnDef<WalletListItem>[] = [
    textColumn<WalletListItem>({
      id: 'customer',
      header: m.finance_ui_sv_col_customer(),
      value: (w) => w.customerName ?? m.finance_sv_customer_unnamed(),
      sub: (w) =>
        m.finance_ui_sv_updated({
          date: formatDateKey(dateKey(w.updatedAt, { timeZone: p?.timezone })),
        }),
      primary: true,
      def: { enableSorting: false, size: 300 },
    }),
    moneyColumn<WalletListItem>({
      id: 'balance',
      header: m.finance_sv_col_balance(),
      amount: (w) => w.balance,
      currency: () => cur,
      def: { enableSorting: false },
    }),
  ];
  const walletModel = createDataTable<WalletListItem>({
    get data() {
      return wallets.data?.wallets ?? [];
    },
    get rowCount() {
      return wallets.data?.total ?? 0;
    },
    columns: walletColumns,
    getRowId: (w) => w.customerId,
    mode: 'server',
    features: { pagination: { pageSizes: [PAGE_SIZE] } },
    state: {
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: onState,
  });
  const tableStatus = (st: string) =>
    st === 'loading' ? 'loading' : st === 'error' ? 'error' : 'data';
</script>

<svelte:head><title>{m.finance_sv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_sv_title()} />
    <PageEmpty
      kind="restricted"
      title={m.finance_ui_sv_restricted_title()}
      description={m.finance_sv_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.finance_sv_title()} description={m.finance_ui_sv_lead()}>
      {#snippet actions()}
        {#if access.issue && !offlineState.active}
          <Button onclick={() => (issueOpen = true)} data-sell-voucher
            ><Icon name="gift" size={16} />{m.finance_sv_issue_button()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}<PageTabs tabs={tabsList} label={m.finance_sv_title()} />{/snippet}
    </PageHeader>

    {#if nothingYet}
      <PageEmpty
        kind="first-run"
        icon="gift"
        title={tab === 'vouchers'
          ? m.finance_sv_vouchers_empty_title()
          : m.finance_sv_wallets_empty_title()}
        description={tab === 'vouchers'
          ? m.finance_sv_vouchers_empty_desc()
          : m.finance_sv_wallets_empty_desc()}
        action={tab === 'vouchers' && access.issue && !offlineState.active
          ? { label: m.finance_sv_issue_button(), icon: 'gift', onclick: () => (issueOpen = true) }
          : tab === 'wallets'
            ? {
                label: m.finance_ui_sv_open_customers(),
                href: `${p.tenant}/customers`,
                icon: 'customers',
              }
            : null}
      />
    {:else}
      {#if !s || Number(s.totalLiability) > 0 || s.vouchersOutstanding > 0}
        <KpiGrid
          label={m.finance_sv_total_liability()}
          loading={summary.isPending}
          error={summary.isError && !s
            ? {
                message: m.finance_ui_sv_error(),
                onRetry: () => summary.refetch(),
                retrying: summary.isFetching,
              }
            : null}
        >
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.finance_sv_total_liability()}
              amount={s?.totalLiability ?? null}
              currency={cur}
              sub={s ? m.finance_ui_sv_vouchers_open({ count: s.vouchersOutstanding }) : null}
              loading={summary.isPending}
            >
              {#if split.length > 1}
                <MiniDonut
                  label={m.finance_ui_sv_split()}
                  data={split}
                  scale={{ kind: 'money', currency: cur }}
                />
              {/if}
            </Kpi>
          {/snippet}
        </KpiGrid>
      {/if}

      {#if tab === 'vouchers'}
        <DataTable
          model={voucherModel}
          label={m.finance_sv_vouchers_caption()}
          status={tableStatus(voucherSection.status)}
          errorMessage={m.finance_ui_sv_list_error()}
          onRetry={() => vouchers.refetch()}
          retrying={vouchers.isFetching}
          rowHref={voucherHref}
          rowLabel={(v) => v.number}
          stickyFirstColumn
          skeletonRows={6}
          exportFilename={null}
        >
          {#snippet toolbarEnd()}
            <Select
              aria-label={`${m.finance_sv_filter_status()}: ${statusOptions.find((o) => o.value === status)?.label ?? ''}`}
              value={status}
              options={statusOptions}
              onValueChange={(v) => setParam('status', v)}
              class="w-44"
            />
          {/snippet}
          {#snippet noResults()}
            <PageEmpty kind="filtered" title={m.finance_sv_no_match()} onClear={clearFilters} />
          {/snippet}
          {#snippet empty()}
            <PageEmpty kind="filtered" title={m.finance_sv_no_match()} onClear={clearFilters} />
          {/snippet}
        </DataTable>
        {#if vouchers.data && Number(vouchers.data.awaitingExpiry) > 0}
          <p class="-mt-6 text-[0.8125rem] text-muted-foreground">
            {m.finance_sv_awaiting_expiry({ amount: money(vouchers.data.awaitingExpiry) })}
          </p>
        {/if}
      {:else}
        <DataTable
          model={walletModel}
          label={m.finance_sv_tab_wallets()}
          status={tableStatus(walletSection.status)}
          errorMessage={m.finance_ui_sv_list_error()}
          onRetry={() => wallets.refetch()}
          retrying={wallets.isFetching}
          rowHref={(w) => `${p.tenant}/customers?customer=${encodeURIComponent(w.customerId)}`}
          rowLabel={(w) => w.customerName ?? m.finance_sv_customer_unnamed()}
          stickyFirstColumn
          skeletonRows={5}
          exportFilename={null}
        >
          {#snippet empty()}
            <PageEmpty
              kind="first-run"
              icon="payments"
              title={m.finance_sv_wallets_empty_title()}
              description={m.finance_sv_wallets_empty_desc()}
            />
          {/snippet}
        </DataTable>
      {/if}
      {#if s && (Number(s.totalLiability) > 0 || s.vouchersOutstanding > 0)}
        <p class="-mt-6 text-xs text-muted-foreground">{m.finance_sv_liability_note()}</p>
      {/if}
    {/if}
  </div>

  {#if access.issue}
    <IssueVoucherDialog
      bind:open={issueOpen}
      {client}
      businessId={p.businessId}
      businessName={p.businessName}
      currency={p.currency}
      timezone={p.timezone}
      onIssued={() => void invalidateStoredValue(queryClient, p!.businessId)}
    />
  {/if}
  <VoucherDetailSheet
    bind:open={
      () => detailOpen,
      (v) => {
        if (!v && detailId) {
          void goto(href({ voucher: null, page: params.get('page') }), {
            replaceState: true,
            keepFocus: true,
            noScroll: true,
          });
        }
      }
    }
    {client}
    businessId={p.businessId}
    businessName={p.businessName}
    voucherId={detailId}
    timezone={p.timezone}
    canVoid={access.void}
    canReplace={access.replace}
  />
{/if}
