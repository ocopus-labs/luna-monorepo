<script lang="ts">
  import {
    fetchGoodsReceipts,
    fetchSuppliers,
    formatDateKey,
    formatDateTime,
    formatMoney,
    purchasingKeys,
    toSectionState,
    type GoodsReceipt,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    cn,
    EmptyState,
    Field,
    Icon,
    Input,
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
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Goods received (RX-04): every goods receipt, against a purchase order or
   * direct from a supplier, newest first, with the supplier's invoice and
   * the landed value (cost roles). Kind, supplier and search live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const kind = $derived<'' | 'po' | 'direct'>(
    params.get('kind') === 'po' || params.get('kind') === 'direct'
      ? (params.get('kind') as 'po' | 'direct')
      : '',
  );
  const supplierId = $derived(params.get('supplier') ?? '');
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    ...(kind ? { kind } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const receipts = createQuery(() => ({
    queryKey: purchasingKeys.receipts(p?.businessId ?? '', filters),
    queryFn: () => fetchGoodsReceipts(client, p!.businessId, filters),
    enabled: !!p && !!access?.goodsReceipts,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchGoodsReceipts>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!kind || !!supplierId || !!q);
  const section = $derived(
    toSectionState(receipts, { isEmpty: (d) => d.receipts.length === 0 && !filtered }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const kindOptions = $derived([
    { value: '', label: m.inv_grn_kind_all() },
    { value: 'po', label: m.inv_grn_kind_po() },
    { value: 'direct', label: m.inv_grn_kind_direct() },
  ]);
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({
      value: s.id,
      label: s.status === 'inactive' ? m.inv_name_archived({ name: s.name }) : s.name,
    })),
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
  let search = $derived(q);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(v: string) {
    search = v;
    clearTimeout(timer);
    timer = setTimeout(() => setParam('q', v.trim()), 300);
  }

  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const detail = (r: GoodsReceipt) => `${p!.tenant}/inventory/goods-received/${r.id}`;
  const invoiceOf = (r: GoodsReceipt) =>
    r.supplierInvoiceNo
      ? r.supplierInvoiceDate
        ? m.inv_grn_invoice_dated({
            number: r.supplierInvoiceNo,
            date: formatDateKey(r.supplierInvoiceDate),
          })
        : r.supplierInvoiceNo
      : '—';
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(receipts.data?.total ?? 0);
  const newHref = $derived(p ? `${p.tenant}/inventory/goods-received/new` : '');
</script>

<svelte:head
  ><title>{m.inv_tab_goods_received()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#snippet source(r: GoodsReceipt)}
  {#if r.kind === 'direct'}
    <Badge tone="neutral">{m.inv_grn_direct()}</Badge>
  {:else}
    <span class="tabular-nums">{r.orderNumber ?? '—'}</span>
  {/if}
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.goodsReceipts}
  <PageHeader title={m.inv_tab_goods_received()} description={m.inv_grn_lead()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="goods-received" />{/snippet}
  </PageHeader>
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="purchasing" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_po_off_body()
        : m.inv_po_forbidden_body({ business: p.businessName })}
      href={featureHref}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_goods_received()} description={m.inv_grn_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="goods-received" />{/snippet}
      {#snippet actions()}
        {#if access.directReceipt}
          <Button href={newHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_grn_new()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.inv_grn_search()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_grn_search_placeholder()}
        />
      </Field.Root>
      <Select
        aria-label={m.inv_grn_kind()}
        value={kind}
        options={kindOptions}
        onValueChange={(v) => setParam('kind', v)}
        class="w-[calc(50%-0.375rem)] sm:w-44"
      />
      {#if access.suppliers}
        <Select
          aria-label={m.inv_supplier()}
          value={supplierId}
          options={supplierOptions}
          onValueChange={(v) => setParam('supplier', v)}
          class="w-[calc(50%-0.375rem)] sm:w-56"
        />
      {/if}
    </div>

    <SectionView
      state={section}
      noun={m.inv_grn_noun()}
      featureLabel={m.inv_title()}
      {featureHref}
      onRetry={() => receipts.refetch()}
      retrying={receipts.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-20" /><Skeleton class="h-4 w-40" /><Skeleton
                class="h-4 w-24 max-md:hidden"
              /><Skeleton class="ml-auto h-4 w-20" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="delivery"
          align="start"
          title={m.inv_grn_empty_title()}
          description={m.inv_grn_empty_desc()}
        >
          {#snippet actions()}
            {#if access.directReceipt}
              <Button href={newHref}><Icon name="plus" size={16} />{m.inv_grn_new()}</Button>
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.receipts.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_grn_no_match()}
            <Button variant="link" class="px-1" href={`${p.tenant}/inventory/goods-received`}
              >{m.inv_show_all()}</Button
            >
          </p>
        {:else}
          <Table.Root
            caption={m.inv_grn_caption()}
            rowNavigation
            class={cn('max-md:hidden', receipts.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_grn_col_number()}</Table.Head>
                <Table.Head>{m.inv_grn_col_received()}</Table.Head>
                <Table.Head>{m.inv_supplier()}</Table.Head>
                <Table.Head>{m.inv_grn_col_against()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_grn_col_invoice()}</Table.Head>
                {#if access.seeCost}
                  <Table.Head numeric>{m.inv_grn_col_landed_value()}</Table.Head>
                {/if}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.receipts as r (r.id)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={detail(r)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                      >{r.grnNumber}</Button
                    >
                  </Table.Cell>
                  <Table.Cell class="whitespace-nowrap text-muted-foreground tabular-nums"
                    >{when(r.receivedAt)}</Table.Cell
                  >
                  <Table.Cell>{r.supplier?.name ?? '—'}</Table.Cell>
                  <Table.Cell class="text-muted-foreground">{@render source(r)}</Table.Cell>
                  <Table.Cell class="text-muted-foreground tabular-nums max-lg:hidden"
                    >{invoiceOf(r)}</Table.Cell
                  >
                  {#if access.seeCost}
                    <Table.Cell numeric class="font-medium"
                      >{r.landedValue ? formatMoney(r.landedValue, p.currency) : '—'}</Table.Cell
                    >
                  {/if}
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul class="divide-y border-y md:hidden" aria-label={m.inv_tab_goods_received()}>
            {#each d.receipts as r (r.id)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(r)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{r.grnNumber} · {r.supplier?.name ?? '—'}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {when(r.receivedAt)} · {r.kind === 'direct'
                        ? m.inv_grn_direct()
                        : (r.orderNumber ?? '—')}
                    </span>
                  </span>
                  {#if access.seeCost && r.landedValue}
                    <span class="shrink-0 text-sm text-foreground tabular-nums"
                      >{formatMoney(r.landedValue, p.currency)}</span
                    >
                  {/if}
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

  {#if access.directReceipt}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={newHref}
        ><Icon name="plus" size={16} />{m.inv_grn_new()}</Button
      >
    </div>
  {/if}
{/if}
