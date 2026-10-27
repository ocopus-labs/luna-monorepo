<script lang="ts">
  import {
    fetchGiftVouchers,
    fetchStoredValueSummary,
    fetchWallets,
    formatDateTime,
    formatMoney,
    invalidateStoredValue,
    storedValueKeys,
    toSectionState,
    type GiftVoucher,
    type GiftVoucherListFilters,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    Field,
    Icon,
    Input,
    PageTabs,
    Select,
    Skeleton,
    StatStrip,
    Table,
    cn,
    type Stat,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { offlineState } from '$lib/offline/status.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import IssueVoucherDialog from '$lib/stored-value/IssueVoucherDialog.svelte';
  import VoucherDetailSheet from '$lib/stored-value/VoucherDetailSheet.svelte';
  import {
    voucherStatusLabel,
    voucherStatusTone,
    voucherValidUntil,
  } from '$lib/stored-value/format';
  import type { PageProps } from './$types';

  /**
   * Finance › Gift vouchers (RX-48): what the business owes in stored value
   * (unspent gift vouchers + customers' store credit, both liabilities in
   * the books until spent; no GST until then), the vouchers sold (status,
   * balance, expiry; sell one, cancel or replace one) and the customers with
   * store credit. MANAGER+ and the accountant. Tab, status and search live
   * in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.storedValue);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const tab = $derived(params.get('tab') === 'wallets' ? 'wallets' : 'vouchers');
  const STATUSES = ['all', 'active', 'expired', 'voided', 'replaced'] as const;
  const status = $derived(
    (STATUSES as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as (typeof STATUSES)[number])
      : 'all',
  );
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived<GiftVoucherListFilters>({
    ...(status !== 'all' ? { status } : {}),
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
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
  const walletPage = $derived({ limit: PAGE_SIZE, offset: (pageNo - 1) * PAGE_SIZE });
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
  const money = (v: string | null | undefined) =>
    v == null || !p ? '—' : formatMoney(v, summary.data?.currency ?? p.currency);
  const stats = $derived<Stat[]>(
    summary.data
      ? [
          {
            id: 'total',
            label: m.finance_sv_total_liability(),
            value: money(summary.data.totalLiability),
          },
          {
            id: 'vouchers',
            label: m.finance_sv_voucher_liability(),
            value: money(summary.data.voucherLiability),
          },
          {
            id: 'wallets',
            label: m.finance_sv_wallet_liability(),
            value: money(summary.data.walletLiability),
          },
          {
            id: 'count',
            label: m.finance_sv_vouchers_outstanding(),
            value: String(summary.data.vouchersOutstanding),
          },
        ]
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
  let search = $derived(q);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(v: string) {
    search = v;
    clearTimeout(timer);
    timer = setTimeout(() => setParam('q', v.trim()), 300);
  }
  $effect(() => () => clearTimeout(timer));

  const tabs = $derived([
    {
      href: href({ tab: null, status: null, q: null }),
      label: m.finance_sv_tab_vouchers(),
      current: tab === 'vouchers',
    },
    {
      href: href({ tab: 'wallets', status: null, q: null }),
      label: m.finance_sv_tab_wallets(),
      current: tab === 'wallets',
    },
  ]);
  const statusOptions = $derived(
    STATUSES.map((s) => ({
      value: s,
      label: s === 'all' ? m.common_all() : voucherStatusLabel(s),
    })),
  );
  const total = $derived(
    tab === 'vouchers' ? (vouchers.data?.total ?? 0) : (wallets.data?.total ?? 0),
  );

  let issueOpen = $state(false);
  let detailOpen = $state(false);
  let detailId = $state<string | null>(null);
  function openDetail(v: GiftVoucher) {
    detailId = v.id;
    detailOpen = true;
  }
</script>

<svelte:head><title>{m.finance_sv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_sv_title()}
    body={m.finance_sv_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.finance_sv_title()}
        </h1>
        <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
          {m.finance_sv_lead()}
        </p>
      </div>
      {#if access.issue && !offlineState.active}
        <Button size="touch" onclick={() => (issueOpen = true)} data-sell-voucher
          ><Icon name="gift" size={20} />{m.finance_sv_issue_button()}</Button
        >
      {/if}
    </header>

    <section class="flex flex-col gap-3" aria-labelledby="sv-totals">
      <h2 id="sv-totals" class="sr-only">{m.finance_sv_total_liability()}</h2>
      {#if summary.data}
        <StatStrip {stats} />
        <p class="text-xs text-muted-foreground">{m.finance_sv_liability_note()}</p>
      {:else}
        <Skeleton class="h-16 w-full" />
      {/if}
    </section>

    <PageTabs {tabs} label={m.finance_sv_title()} class="border-b" />

    {#if tab === 'vouchers'}
      <div class="flex flex-wrap items-end gap-3">
        <Field.Root class="w-full sm:w-64">
          <Field.Label class="sr-only">{m.finance_sv_search()}</Field.Label>
          <Input
            type="search"
            value={search}
            oninput={(e) => onSearch(e.currentTarget.value)}
            placeholder={m.finance_sv_search()}
          />
        </Field.Root>
        <Select
          aria-label={`${m.finance_sv_filter_status()}: ${statusOptions.find((o) => o.value === status)?.label ?? ''}`}
          value={status}
          options={statusOptions}
          onValueChange={(v) => setParam('status', v)}
          class="w-full sm:w-48"
        />
      </div>
      {#if vouchers.data && Number(vouchers.data.awaitingExpiry) > 0}
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.finance_sv_awaiting_expiry({ amount: money(vouchers.data.awaitingExpiry) })}
        </p>
      {/if}
      <SectionView
        state={voucherSection}
        noun={m.finance_sv_vouchers_noun()}
        featureLabel={m.finance_sv_title()}
        onRetry={() => vouchers.refetch()}
        retrying={vouchers.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-20 max-md:hidden" /><Skeleton
                  class="ml-auto h-4 w-20"
                />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="gift"
            align="start"
            title={m.finance_sv_vouchers_empty_title()}
            description={m.finance_sv_vouchers_empty_desc()}
          />
        {/snippet}
        {#snippet data(d)}
          {#if d.vouchers.length === 0}
            <p class="border-y py-10 text-center text-sm text-muted-foreground">
              {m.finance_sv_no_match()}
            </p>
          {:else}
            <Table.Root
              caption={m.finance_sv_vouchers_caption()}
              rowNavigation
              class={cn(vouchers.isFetching && 'opacity-70')}
            >
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.finance_sv_col_voucher()}</Table.Head>
                  <Table.Head>{m.finance_sv_col_status()}</Table.Head>
                  <Table.Head numeric class="max-md:hidden">{m.finance_sv_col_value()}</Table.Head>
                  <Table.Head numeric>{m.finance_sv_col_balance()}</Table.Head>
                  <Table.Head class="max-lg:hidden">{m.finance_sv_col_expires()}</Table.Head>
                  <Table.Head class="max-lg:hidden">{m.finance_sv_col_sold()}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each d.vouchers as v (v.id)}
                  <Table.Row>
                    <Table.Cell>
                      <Button
                        variant="link"
                        data-row-primary
                        class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                        onclick={() => openDetail(v)}>{v.number}</Button
                      >
                    </Table.Cell>
                    <Table.Cell
                      ><Badge tone={voucherStatusTone(v.status)}
                        >{voucherStatusLabel(v.status)}</Badge
                      ></Table.Cell
                    >
                    <Table.Cell numeric class="text-muted-foreground max-md:hidden"
                      >{money(v.faceValue)}</Table.Cell
                    >
                    <Table.Cell numeric class="font-medium">{money(v.balance)}</Table.Cell>
                    <Table.Cell class="text-muted-foreground max-lg:hidden"
                      >{v.expiresAt
                        ? voucherValidUntil(v.expiresAt, p.timezone)
                        : m.finance_sv_no_expiry()}</Table.Cell
                    >
                    <Table.Cell class="text-muted-foreground max-lg:hidden"
                      >{formatDateTime(v.issuedAt, { timeZone: p.timezone })}</Table.Cell
                    >
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          {/if}
        {/snippet}
      </SectionView>
    {:else}
      <SectionView
        state={walletSection}
        noun={m.finance_sv_wallets_noun()}
        featureLabel={m.finance_sv_title()}
        onRetry={() => wallets.refetch()}
        retrying={wallets.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-4 w-20" />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="payments"
            align="start"
            title={m.finance_sv_wallets_empty_title()}
            description={m.finance_sv_wallets_empty_desc()}
          />
        {/snippet}
        {#snippet data(d)}
          <ul class={cn('divide-y border-y', wallets.isFetching && 'opacity-70')}>
            {#each d.wallets as w (w.customerId)}
              <li>
                <Button
                  variant="ghost"
                  href={`${p.tenant}/customers?customer=${encodeURIComponent(w.customerId)}`}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{w.customerName ?? m.finance_sv_customer_unnamed()}</span
                    >
                    <span class="text-xs text-muted-foreground"
                      >{formatDateTime(w.updatedAt, { timeZone: p.timezone })}</span
                    >
                  </span>
                  <span class="shrink-0 text-sm font-medium text-foreground tabular-nums"
                    >{money(w.balance)}</span
                  >
                </Button>
              </li>
            {/each}
          </ul>
        {/snippet}
      </SectionView>
    {/if}

    {#if total > PAGE_SIZE}
      <nav class="flex items-center justify-end gap-2" aria-label={m.inv_pages()}>
        <Button
          variant="outline"
          size="sm"
          disabled={pageNo <= 1}
          href={href({ page: String(pageNo - 1) })}
          ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
        >
        <Button
          variant="outline"
          size="sm"
          disabled={pageNo * PAGE_SIZE >= total}
          href={href({ page: String(pageNo + 1) })}
          >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
        >
      </nav>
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
    bind:open={detailOpen}
    {client}
    businessId={p.businessId}
    businessName={p.businessName}
    voucherId={detailId}
    timezone={p.timezone}
    canVoid={access.void}
    canReplace={access.replace}
  />
{/if}
