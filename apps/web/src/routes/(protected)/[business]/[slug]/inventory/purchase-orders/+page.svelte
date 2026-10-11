<script lang="ts">
  import {
    fetchPurchaseOrders,
    fetchSuppliers,
    formatDateKey,
    formatMoney,
    purchasingKeys,
    toSectionState,
    type PurchaseOrder,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, EmptyState, Field, Icon, Input, Select, Skeleton, cn } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import {
    PO_STATUS_TONE,
    PO_TABS,
    poStatusLabel,
    receivedProgress,
    type PoTab,
  } from '$lib/inventory/purchasing';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Purchase orders (PRD 09 INV-FR-24, inventory-brief §5.7): status,
   * supplier and search filters held in the URL; each row says how much of
   * the order has arrived. Totals are the server's, for cost roles only.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const tab = $derived<PoTab>(
    (PO_TABS.find((t) => t.id === params.get('status'))?.id ?? 'open') as PoTab,
  );
  const supplierId = $derived(params.get('supplier') ?? '');
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    ...(tab !== 'all' ? { status: tab } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const orders = createQuery(() => ({
    queryKey: purchasingKeys.orders(p?.businessId ?? '', filters),
    queryFn: () => fetchPurchaseOrders(client, p!.businessId, filters),
    enabled: !!p && !!access?.purchaseOrders,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPurchaseOrders>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(tab !== 'open' || !!supplierId || !!q);
  const section = $derived(
    toSectionState(orders, { isEmpty: (d) => d.orders.length === 0 && !filtered }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  const statusOptions = PO_TABS.map((t) => ({ value: t.id, label: t.label }));
  const supplierOptions = $derived([
    { value: '', label: 'Every supplier' },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({
      value: s.id,
      label: s.status === 'inactive' ? `${s.name} (archived)` : s.name,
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
  // Follows the URL; typing overrides it until the debounce writes it back.
  let search = $derived(q);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(v: string) {
    search = v;
    clearTimeout(timer);
    timer = setTimeout(() => setParam('q', v.trim()), 300);
  }

  const day = (key: string | null) => (key ? formatDateKey(key) : '—');
  const detail = (po: PurchaseOrder) => `${p!.tenant}/inventory/purchase-orders/${po.id}`;
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(orders.data?.total ?? 0);
</script>

<svelte:head
  ><title>Purchase orders · Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#snippet supplierName(po: PurchaseOrder)}
  {#if po.supplier}
    {po.supplier.name}{#if po.supplier.status === 'inactive'}
      <span class="text-muted-foreground"> · archived</span>{/if}
  {:else}
    <span class="text-muted-foreground">No supplier</span>
  {/if}
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseOrders}
  <InventoryHeader
    page={p}
    {access}
    current="purchase-orders"
    title="Purchase orders"
    lead="What you’ve ordered."
  />
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? 'Inventory is turned off'
        : 'You can’t open purchase orders'}
      body={access.reason === 'feature_disabled'
        ? 'Turn on Inventory in Settings → Features to order stock.'
        : `Your role in ${p.businessName} doesn’t include purchasing.`}
      href={featureHref}
      action="Open Features"
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <InventoryHeader
      page={p}
      {access}
      current="purchase-orders"
      lead="What you’ve ordered, and what has arrived."
    >
      {#snippet actions()}
        {#if access.managePurchasing}
          <Button href={`${p.tenant}/inventory/purchase-orders/new`} class="max-sm:hidden"
            ><Icon name="plus" size={16} />New PO</Button
          >
        {/if}
      {/snippet}
    </InventoryHeader>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">Search purchase orders</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder="PO number or supplier"
        />
      </Field.Root>
      <Select
        aria-label="Status"
        value={tab}
        options={statusOptions}
        onValueChange={(v) => setParam('status', v === 'open' ? '' : v)}
        class="w-[calc(50%-0.375rem)] sm:w-44"
      />
      {#if access.suppliers}
        <Select
          aria-label="Supplier"
          value={supplierId}
          options={supplierOptions}
          onValueChange={(v) => setParam('supplier', v)}
          class="w-[calc(50%-0.375rem)] sm:w-56"
        />
      {/if}
    </div>

    <SectionView
      state={section}
      noun="purchase orders"
      featureLabel="Inventory"
      {featureHref}
      onRetry={() => orders.refetch()}
      retrying={orders.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-20" /><Skeleton class="h-4 w-40" /><Skeleton
                class="ml-auto h-5 w-24 rounded-full"
              /><Skeleton class="h-4 w-20 max-md:hidden" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="cart"
          align="start"
          title="No purchase orders yet"
          description="Raise a PO when you order from a supplier. When the delivery comes in, receive it against the order: what was weighed goes on the shelf, and the cost you paid updates the average."
        >
          {#snippet actions()}
            {#if access.managePurchasing}
              <Button href={`${p.tenant}/inventory/purchase-orders/new`}
                ><Icon name="plus" size={16} />New PO</Button
              >
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.orders.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            No purchase orders match.
            <Button
              variant="link"
              class="px-1"
              href={`${p.tenant}/inventory/purchase-orders?status=all`}>Show all</Button
            >
          </p>
        {:else}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn(
                'w-full border-collapse text-[0.875rem]',
                orders.isFetching && 'opacity-70',
              )}
            >
              <caption class="sr-only">Purchase orders, newest first</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">PO</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Supplier</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Status</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Ordered</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden">Expected</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Received</th>
                  {#if access.seeCost}
                    <th scope="col" class="py-2 text-right font-medium">Total</th>
                  {/if}
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.orders as po (po.id)}
                  <tr class="transition-colors hover:bg-muted/50">
                    <td class="py-1.5 pr-3">
                      <Button
                        variant="ghost"
                        href={detail(po)}
                        class="h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-medium text-foreground tabular-nums"
                      >
                        <span>{po.orderNumber}</span>
                        {#if po.source === 'auto_reorder'}
                          <span class="text-xs font-normal text-muted-foreground">Auto-reorder</span
                          >
                        {/if}
                      </Button>
                    </td>
                    <td class="py-3 pr-3 text-foreground">{@render supplierName(po)}</td>
                    <td class="py-3 pr-3">
                      <Badge tone={PO_STATUS_TONE[po.status]}>{poStatusLabel(po.status)}</Badge>
                    </td>
                    <td class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums"
                      >{day(po.orderDate)}</td
                    >
                    <td
                      class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums max-lg:hidden"
                      >{day(po.expectedDate)}</td
                    >
                    <td class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums">
                      {po.status === 'draft' || po.status === 'cancelled'
                        ? `${po.lineCount} line${po.lineCount === 1 ? '' : 's'}`
                        : receivedProgress(po)}
                    </td>
                    {#if access.seeCost}
                      <td class="py-3 text-right font-medium text-foreground tabular-nums"
                        >{po.totalAmount ? formatMoney(po.totalAmount, p.currency) : '—'}</td
                      >
                    {/if}
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label="Purchase orders">
            {#each d.orders as po (po.id)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(po)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{po.orderNumber} · {@render supplierName(po)}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {day(po.orderDate)} · {po.status === 'draft' || po.status === 'cancelled'
                        ? `${po.lineCount} line${po.lineCount === 1 ? '' : 's'}`
                        : `${receivedProgress(po)} received`}{po.source === 'auto_reorder'
                        ? ' · Auto-reorder'
                        : ''}
                    </span>
                  </span>
                  <span class="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={PO_STATUS_TONE[po.status]}>{poStatusLabel(po.status)}</Badge>
                    {#if access.seeCost && po.totalAmount}
                      <span class="text-sm text-foreground tabular-nums"
                        >{formatMoney(po.totalAmount, p.currency)}</span
                      >
                    {/if}
                  </span>
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav
              class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
              aria-label="Pages"
            >
              <span class="tabular-nums" role="status"
                >{(pageNo - 1) * PAGE_SIZE + 1}–{Math.min(total, pageNo * PAGE_SIZE)} of {total}</span
              >
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  href={pageHref(pageNo - 1)}><Icon name="chevron-left" size={16} />Previous</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo * PAGE_SIZE >= total}
                  href={pageHref(pageNo + 1)}>Next<Icon name="chevron-right" size={16} /></Button
                >
              </span>
            </nav>
          {/if}
        {/if}
      {/snippet}
    </SectionView>
  </div>

  {#if access.managePurchasing}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={`${p.tenant}/inventory/purchase-orders/new`}
        ><Icon name="plus" size={16} />New PO</Button
      >
    </div>
  {/if}
{/if}
