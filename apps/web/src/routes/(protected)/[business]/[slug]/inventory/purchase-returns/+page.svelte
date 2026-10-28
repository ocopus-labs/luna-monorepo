<script lang="ts">
  import {
    fetchPurchaseReturns,
    fetchSuppliers,
    formatDateKey,
    formatMoney,
    purchasingKeys,
    toSectionState,
    type PurchaseReturn,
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
  import { RETURN_KIND_OPTIONS, returnKindLabel, returnReasonLabel } from '$lib/inventory/returns';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Purchase returns (RX-06): goods sent back to suppliers, each with its
   * debit note, newest first: against a posted bill or from stock without
   * one, the value, the tax reversed and the reason. Kind, supplier and
   * search live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const kind = $derived<'' | 'bill' | 'stock'>(
    (['bill', 'stock'] as const).find((k) => k === params.get('kind')) ?? '',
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

  const returns = createQuery(() => ({
    queryKey: purchasingKeys.returns(p?.businessId ?? '', filters),
    queryFn: () => fetchPurchaseReturns(client, p!.businessId, filters),
    enabled: !!p && !!access?.purchaseReturns,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPurchaseReturns>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!kind || !!supplierId || !!q);
  const section = $derived(
    toSectionState(returns, { isEmpty: (d) => d.returns.length === 0 && !filtered }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const kindOptions = $derived(RETURN_KIND_OPTIONS.map((t) => ({ value: t.id, label: t.label() })));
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
  $effect(() => () => clearTimeout(timer));

  const detail = (r: PurchaseReturn) => `${p!.tenant}/inventory/purchase-returns/${r.id}`;
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(returns.data?.total ?? 0);
  const newHref = $derived(p ? `${p.tenant}/inventory/purchase-returns/new` : '');
</script>

<svelte:head
  ><title>{m.inv_tab_returns()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseReturns}
  <PageHeader title={m.inv_tab_returns()} description={m.inv_ret_lead()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="returns" />{/snippet}
  </PageHeader>
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="purchasing" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_po_off_body()
        : m.inv_ret_forbidden({ business: p.businessName })}
      href={featureHref}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_returns()} description={m.inv_ret_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="returns" />{/snippet}
      {#snippet actions()}
        {#if access.enterReturn}
          <Button href={newHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_ret_new()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.inv_ret_search()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_ret_search_placeholder()}
        />
      </Field.Root>
      <Select
        aria-label={m.inv_ret_col_kind()}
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
      noun={m.inv_ret_noun()}
      featureLabel={m.inv_title()}
      {featureHref}
      onRetry={() => returns.refetch()}
      retrying={returns.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-40" /><Skeleton
                class="h-4 w-24 max-md:hidden"
              /><Skeleton class="ml-auto h-4 w-20" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="receipts"
          align="start"
          title={m.inv_ret_empty_title()}
          description={m.inv_ret_empty_desc()}
        >
          {#snippet actions()}
            {#if access.enterReturn}
              <Button href={newHref}><Icon name="plus" size={16} />{m.inv_ret_new()}</Button>
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.returns.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_ret_no_match()}
            <Button variant="link" class="px-1" href={`${p.tenant}/inventory/purchase-returns`}
              >{m.inv_show_all()}</Button
            >
          </p>
        {:else}
          <Table.Root
            caption={m.inv_ret_caption()}
            rowNavigation
            class={cn('max-md:hidden', returns.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_ret_col_number()}</Table.Head>
                <Table.Head>{m.inv_supplier()}</Table.Head>
                <Table.Head>{m.inv_ret_col_against()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_ret_col_reason()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_ret_col_date()}</Table.Head>
                <Table.Head numeric>{m.inv_ret_col_total()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.returns as r (r.id)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={detail(r)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                      >{r.debitNoteNumber}</Button
                    >
                  </Table.Cell>
                  <Table.Cell>{r.supplier.name}</Table.Cell>
                  <Table.Cell class="text-muted-foreground tabular-nums">
                    {#if r.bill}
                      {r.bill.billNumber} · {r.againstInvoiceNo}
                    {:else}
                      <Badge tone="outline">{returnKindLabel(r.kind)}</Badge>
                    {/if}
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground max-lg:hidden"
                    >{returnReasonLabel(r.reasonCode)}</Table.Cell
                  >
                  <Table.Cell class="text-muted-foreground tabular-nums max-lg:hidden"
                    >{formatDateKey(r.debitNoteDate)}</Table.Cell
                  >
                  <Table.Cell numeric class="font-medium"
                    >{formatMoney(r.totalAmount, p.currency)}</Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul
            class={cn('divide-y border-y md:hidden', returns.isFetching && 'opacity-70')}
            aria-label={m.inv_tab_returns()}
          >
            {#each d.returns as r (r.id)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(r)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{r.debitNoteNumber} · {r.supplier.name}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {r.bill ? r.bill.billNumber : returnKindLabel(r.kind)} · {returnReasonLabel(
                        r.reasonCode,
                      )} · {formatDateKey(r.debitNoteDate)}
                    </span>
                  </span>
                  <span class="shrink-0 text-sm text-foreground tabular-nums"
                    >{formatMoney(r.totalAmount, p.currency)}</span
                  >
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

  {#if access.enterReturn}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={newHref}
        ><Icon name="plus" size={16} />{m.inv_ret_new()}</Button
      >
    </div>
  {/if}
{/if}
