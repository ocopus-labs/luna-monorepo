<script lang="ts">
  import {
    fetchTransfers,
    formatDateTime,
    formatMoney,
    toSectionState,
    transferKeys,
    type StockTransfer,
    type TransferFilters,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    cn,
    EmptyState,
    Icon,
    PageHeader,
    Select,
    Skeleton,
    Table,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import {
    TRANSFER_STATUS_FILTERS,
    counterparty,
    transferStatusLabel,
    transferStatusTone,
    type TransferStatus,
  } from '$lib/inventory/transfers';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Inventory › Transfers (RX-10): stock moving between this outlet and its
   * branches or warehouse, newest first. Direction (sent / received) and
   * status live in the URL. Values at cost only for roles that see cost
   * (the API leaves them out for the rest).
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;

  const direction = $derived<'' | 'in' | 'out'>(
    params.get('direction') === 'in' || params.get('direction') === 'out'
      ? (params.get('direction') as 'in' | 'out')
      : '',
  );
  const status = $derived<TransferStatus | ''>(
    (TRANSFER_STATUS_FILTERS as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as TransferStatus)
      : '',
  );
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived<TransferFilters>({
    ...(direction ? { direction } : {}),
    ...(status ? { status } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const list = createQuery(() => ({
    queryKey: transferKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchTransfers(client, p!.businessId, filters),
    enabled: !!p && !!access?.transfers,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchTransfers>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const filtered = $derived(!!direction || !!status);
  const section = $derived(
    toSectionState(list, { isEmpty: (d) => d.transfers.length === 0 && !filtered }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const directionOptions = $derived([
    { value: '', label: m.inv_tr_dir_all() },
    { value: 'out', label: m.inv_tr_dir_out() },
    { value: 'in', label: m.inv_tr_dir_in() },
  ]);
  const statusOptions = $derived([
    { value: '', label: m.inv_tr_status_all() },
    ...TRANSFER_STATUS_FILTERS.map((s) => ({ value: s, label: transferStatusLabel(s) })),
  ]);

  function setParam(key: string, value: string) {
    const url = new URL(page.url);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const detail = (t: StockTransfer) => `${p!.tenant}/inventory/transfers/${t.id}`;
  const route = (t: StockTransfer) =>
    t.side === 'source'
      ? m.inv_tr_to({ outlet: counterparty(t).name })
      : m.inv_tr_from({ outlet: counterparty(t).name });
  const total = $derived(list.data?.total ?? 0);
  const newHref = $derived(p ? `${p.tenant}/inventory/transfers/new` : '');
</script>

<svelte:head
  ><title>{m.inv_tab_transfers()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.transfers}
  <PageHeader title={m.inv_tab_transfers()} description={m.inv_tr_lead()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="transfers" />{/snippet}
  </PageHeader>
  {#if access.transfersReason === 'plan'}
    <PlanLockedNotice feature="stock-transfers" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.transfersReason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.transfersReason === 'feature_disabled'
        ? m.inv_tr_off_title()
        : m.inv_tr_forbidden_title()}
      body={access.transfersReason === 'feature_disabled'
        ? m.inv_tr_off_body()
        : m.inv_tr_forbidden_body({ business: p.businessName })}
      href={access.transfersReason === 'feature_disabled' ? featureHref : null}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_transfers()} description={m.inv_tr_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="transfers" />{/snippet}
      {#snippet actions()}
        {#if access.manageTransfers}
          <Button href={newHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_tr_new()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <div class="flex flex-wrap items-end gap-3">
      <Select
        aria-label={m.inv_tr_direction()}
        value={direction}
        options={directionOptions}
        onValueChange={(v) => setParam('direction', v)}
        class="w-[calc(50%-0.375rem)] sm:w-44"
      />
      <Select
        aria-label={m.inv_tr_status()}
        value={status}
        options={statusOptions}
        onValueChange={(v) => setParam('status', v)}
        class="w-[calc(50%-0.375rem)] sm:w-52"
      />
    </div>

    <SectionView
      state={section}
      noun={m.inv_tr_noun()}
      featureLabel={m.inv_title()}
      {featureHref}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24" /><Skeleton
                class="h-4 w-20 max-md:hidden"
              /><Skeleton class="ml-auto h-6 w-24 rounded-full" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="transfer"
          align="start"
          title={m.inv_tr_empty_title()}
          description={m.inv_tr_empty_desc()}
        >
          {#snippet actions()}
            {#if access.manageTransfers}
              <Button href={newHref}><Icon name="plus" size={16} />{m.inv_tr_new()}</Button>
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.transfers.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_tr_no_match()}
            <Button variant="link" class="px-1" href={`${p.tenant}/inventory/transfers`}
              >{m.inv_show_all()}</Button
            >
          </p>
        {:else}
          <Table.Root
            caption={m.inv_tr_caption()}
            rowNavigation
            class={cn('max-md:hidden', list.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_tr_col_transfer()}</Table.Head>
                <Table.Head>{m.inv_tr_col_created()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_tr_col_challan()}</Table.Head>
                <Table.Head numeric>{m.inv_tr_col_lines()}</Table.Head>
                {#if access.seeCost}
                  <Table.Head numeric class="max-lg:hidden">{m.inv_tr_col_value()}</Table.Head>
                {/if}
                <Table.Head>{m.inv_tr_status()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.transfers as t (t.id)}
                <Table.Row data-transfer-row={t.id}>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={detail(t)}
                      data-row-primary
                      class="h-auto min-h-11 justify-start gap-2 p-0 font-medium text-foreground"
                    >
                      <Icon
                        name={t.side === 'source' ? 'arrow-up-right' : 'arrow-down'}
                        size={16}
                        class="text-muted-foreground"
                      />{route(t)}
                    </Button>
                  </Table.Cell>
                  <Table.Cell class="whitespace-nowrap text-muted-foreground tabular-nums"
                    >{when(t.createdAt)}</Table.Cell
                  >
                  <Table.Cell class="text-muted-foreground tabular-nums max-lg:hidden"
                    >{t.invoice?.number ?? t.challanNumber ?? '—'}</Table.Cell
                  >
                  <Table.Cell numeric>{t.lineCount}</Table.Cell>
                  {#if access.seeCost}
                    <Table.Cell numeric class="max-lg:hidden"
                      >{t.valueSent && t.dispatchedAt
                        ? formatMoney(t.valueSent, p.currency)
                        : '—'}</Table.Cell
                    >
                  {/if}
                  <Table.Cell
                    ><Badge tone={transferStatusTone(t.status)}
                      >{transferStatusLabel(t.status)}</Badge
                    ></Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul class="divide-y border-y md:hidden" aria-label={m.inv_tab_transfers()}>
            {#each d.transfers as t (t.id)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(t)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{route(t)}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {when(t.createdAt)}{(t.invoice?.number ?? t.challanNumber)
                        ? ` · ${t.invoice?.number ?? t.challanNumber}`
                        : ''}
                    </span>
                  </span>
                  <Badge tone={transferStatusTone(t.status)}>{transferStatusLabel(t.status)}</Badge>
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav
              class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
              aria-label={m.inv_pages()}
            >
              <span class="tabular-nums" role="status"
                >{m.inv_range_of({
                  first: (pageNo - 1) * PAGE_SIZE + 1,
                  last: Math.min(total, pageNo * PAGE_SIZE),
                  total,
                })}</span
              >
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  href={pageHref(pageNo - 1)}
                  ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo * PAGE_SIZE >= total}
                  href={pageHref(pageNo + 1)}
                  >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
                >
              </span>
            </nav>
          {/if}
        {/if}
      {/snippet}
    </SectionView>
  </div>

  {#if access.manageTransfers}
    <div
      class="fixed inset-x-0 bottom-[var(--shell-bottom-inset,0px)] z-20 border-t bg-background px-4 py-3 sm:hidden"
    >
      <Button class="w-full" size="touch" href={newHref}
        ><Icon name="plus" size={16} />{m.inv_tr_new()}</Button
      >
    </div>
  {/if}
{/if}
