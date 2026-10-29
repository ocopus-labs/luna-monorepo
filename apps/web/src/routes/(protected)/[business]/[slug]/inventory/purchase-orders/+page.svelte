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
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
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

  const statusOptions = $derived(PO_TABS.map((t) => ({ value: t.id, label: t.label() })));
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
  ><title>{m.inv_purchase_orders_back()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#snippet supplierName(po: PurchaseOrder)}
  {#if po.supplier}
    {po.supplier.name}{#if po.supplier.status === 'inactive'}
      <span class="text-muted-foreground"> · {m.inv_archived_lower()}</span>{/if}
  {:else}
    <span class="text-muted-foreground">{m.inv_no_supplier()}</span>
  {/if}
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseOrders}
  <PageHeader title={m.inv_tab_purchase_orders()} description={m.inv_po_lead_short()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="purchase-orders" />{/snippet}
  </PageHeader>
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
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
    <PageHeader title={m.inv_tab_purchase_orders()} description={m.inv_po_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="purchase-orders" />{/snippet}
      {#snippet actions()}
        {#if access.managePurchasing}
          <Button href={`${p.tenant}/inventory/purchase-orders/new`} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_new_po()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.inv_po_search()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_po_search_placeholder()}
        />
      </Field.Root>
      <Select
        aria-label={m.inv_status()}
        value={tab}
        options={statusOptions}
        onValueChange={(v) => setParam('status', v === 'open' ? '' : v)}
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
      noun={m.inv_noun_purchase_orders()}
      featureLabel={m.inv_title()}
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
          title={m.inv_po_empty_title()}
          description={m.inv_po_empty_desc()}
        >
          {#snippet actions()}
            {#if access.managePurchasing}
              <Button href={`${p.tenant}/inventory/purchase-orders/new`}
                ><Icon name="plus" size={16} />{m.inv_new_po()}</Button
              >
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.orders.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_po_no_match()}
            <Button
              variant="link"
              class="px-1"
              href={`${p.tenant}/inventory/purchase-orders?status=all`}>{m.inv_show_all()}</Button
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
              <caption class="sr-only">{m.inv_po_caption()}</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">{m.inv_po()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.inv_supplier()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.inv_status()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.inv_ordered()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden">{m.inv_expected()}</th
                  >
                  <th scope="col" class="py-2 pr-3 font-medium">{m.inv_po_status_received()}</th>
                  {#if access.seeCost}
                    <th scope="col" class="py-2 text-right font-medium">{m.inv_total()}</th>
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
                          <span class="text-xs font-normal text-muted-foreground"
                            >{m.inv_auto_reorder()}</span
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
                        ? m.inv_lines_plural({ count: po.lineCount })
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
          <ul class="divide-y border-y md:hidden" aria-label={m.inv_purchase_orders_back()}>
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
                        ? m.inv_lines_plural({ count: po.lineCount })
                        : m.inv_progress_received({ progress: receivedProgress(po) })}{po.source ===
                      'auto_reorder'
                        ? ` · ${m.inv_auto_reorder()}`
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

  {#if access.managePurchasing}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={`${p.tenant}/inventory/purchase-orders/new`}
        ><Icon name="plus" size={16} />{m.inv_new_po()}</Button
      >
    </div>
  {/if}
{/if}
