<script lang="ts">
  import {
    ApiError,
    deleteSupplier,
    fetchPurchaseOrders,
    fetchSupplier,
    fetchSuppliers,
    formatDateKey,
    formatMoney,
    invalidatePurchasing,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    updateSupplier,
    type Supplier,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    EmptyState,
    Field,
    Icon,
    Input,
    PageTabs,
    Sheet,
    Skeleton,
    cn,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel } from '$lib/inventory/format';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import { PO_STATUS_TONE, poStatusLabel } from '$lib/inventory/purchasing';
  import SupplierFormDialog from '$lib/inventory/SupplierFormDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Suppliers (PRD 09 §5.2, INV-FR-16..21): who you buy from. Search and
   * Active / Archived in the URL; a row opens the supplier's sheet with its
   * contact details and purchase orders. Managers add, edit, archive and
   * delete (a supplier on a PO can only be archived).
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const params = $derived(page.url.searchParams);
  const status = $derived<'active' | 'inactive'>(
    params.get('status') === 'archived' ? 'inactive' : 'active',
  );
  const q = $derived(params.get('q') ?? '');
  const PAGE_SIZE = 50;
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    status,
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });
  const openId = $derived(params.get('supplier'));

  const list = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', filters),
    queryFn: () => fetchSuppliers(client, p!.businessId, filters),
    enabled: !!p && !!access?.suppliers,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchSuppliers>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const section = $derived(
    toSectionState(list, {
      isEmpty: (d) => d.suppliers.length === 0 && status === 'active' && !q,
    }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  const one = createQuery(() => ({
    queryKey: purchasingKeys.supplier(p?.businessId ?? '', openId ?? ''),
    queryFn: () => fetchSupplier(client, p!.businessId, openId!),
    enabled: !!p && !!openId && openId !== 'new',
  }));
  const pos = createQuery(() => ({
    queryKey: purchasingKeys.orders(p?.businessId ?? '', { supplierId: openId ?? '', limit: 10 }),
    queryFn: () => fetchPurchaseOrders(client, p!.businessId, { supplierId: openId!, limit: 10 }),
    enabled: !!p && !!openId && openId !== 'new' && !!access?.purchaseOrders,
  }));
  const oneSection = $derived(toSectionState(one, { isEmpty: () => false }));
  const posSection = $derived(toSectionState(pos, { isEmpty: (d) => d.orders.length === 0 }));

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v) url.searchParams.set(k, v);
      else url.searchParams.delete(k);
    }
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
    timer = setTimeout(() => setParams({ q: v.trim() || null, page: null }), 300);
  }

  let formOpen = $state(false);
  let editing = $state<Supplier | null>(null);
  $effect(() => {
    if (openId === 'new' && access?.manageSuppliers) {
      editing = null;
      formOpen = true;
    }
  });
  $effect(() => {
    if (!formOpen && openId === 'new') setParams({ supplier: null });
  });

  let confirmDelete = $state(false);
  let busy = $state(false);
  let sheetError = $state<string | null>(null);
  let offerArchive = $state(false);

  async function setStatus(s: Supplier, next: 'active' | 'inactive') {
    busy = true;
    sheetError = null;
    try {
      await updateSupplier(client, p!.businessId, s.id, { status: next });
      await invalidatePurchasing(queryClient, p!.businessId);
      toast.success(next === 'inactive' ? `${s.name} archived` : `${s.name} restored`);
      offerArchive = false;
    } catch (e) {
      sheetError = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
  async function remove(s: Supplier) {
    busy = true;
    sheetError = null;
    try {
      await deleteSupplier(client, p!.businessId, s.id);
      await invalidatePurchasing(queryClient, p!.businessId);
      toast.success(`${s.name} deleted`);
      confirmDelete = false;
      setParams({ supplier: null });
    } catch (e) {
      confirmDelete = false;
      sheetError = toPresentedError(e).message;
      offerArchive = e instanceof ApiError && e.code === 'SUPPLIER_HAS_PURCHASE_ORDERS';
    } finally {
      busy = false;
    }
  }
  $effect(() => {
    void openId;
    sheetError = null;
    offerArchive = false;
  });

  const tabs = $derived([
    {
      href: `?status=active${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      label: 'Active',
      current: status === 'active',
    },
    {
      href: `?status=archived${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      label: 'Archived',
      current: status === 'inactive',
    },
  ]);
  const cats = (s: Supplier) =>
    s.categories.length ? s.categories.map(categoryLabel).join(', ') : '—';
  const total = $derived(list.data?.total ?? 0);
</script>

<svelte:head><title>Suppliers · Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#snippet row(label: string, value: string | null | undefined, mono = false)}
  <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-2.5 text-sm">
    <dt class="text-muted-foreground">{label}</dt>
    <dd class={cn('text-foreground', mono && 'font-mono', !value && 'text-muted-foreground')}>
      {value || '—'}
    </dd>
  </div>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.suppliers}
  <InventoryHeader
    page={p}
    {access}
    current="suppliers"
    title="Suppliers"
    lead="Who you buy from."
  />
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? 'Inventory is turned off'
        : 'You can’t open suppliers'}
      body={access.reason === 'feature_disabled'
        ? 'Turn on Inventory in Settings → Features.'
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
      current="suppliers"
      lead="Who you buy from, and how to reach them."
    >
      {#snippet actions()}
        {#if access.manageSuppliers}
          <Button
            class="max-sm:hidden"
            onclick={() => {
              editing = null;
              formOpen = true;
            }}><Icon name="plus" size={16} />Add supplier</Button
          >
        {/if}
      {/snippet}
    </InventoryHeader>

    <div class="flex flex-wrap items-end justify-between gap-3">
      <PageTabs label="Supplier status" {tabs} />
      <Field.Root class="w-full sm:w-72">
        <Field.Label class="sr-only">Search suppliers</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder="Name, contact or phone"
        />
      </Field.Root>
    </div>

    <SectionView
      state={section}
      noun="suppliers"
      featureLabel="Inventory"
      {featureHref}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-28 max-md:hidden" /><Skeleton
                class="ml-auto h-4 w-24"
              />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="store"
          align="start"
          title="No suppliers yet"
          description="Add the people you buy from: the dairy, the vegetable vendor, the cash-and-carry. Purchase orders name a supplier, and you can call or email them from here."
        >
          {#snippet actions()}
            {#if access.manageSuppliers}
              <Button
                onclick={() => {
                  editing = null;
                  formOpen = true;
                }}><Icon name="plus" size={16} />Add supplier</Button
              >
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.suppliers.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {q
              ? `No supplier matches “${q}”.`
              : status === 'inactive'
                ? 'No archived suppliers.'
                : 'No suppliers.'}
          </p>
        {:else}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn('w-full border-collapse text-[0.875rem]', list.isFetching && 'opacity-70')}
            >
              <caption class="sr-only">Suppliers</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">Name</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Contact</th>
                  <th scope="col" class="py-2 pr-3 font-medium">Phone</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden">Supplies</th>
                  <th scope="col" class="py-2 text-right font-medium">POs</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.suppliers as s (s.id)}
                  <tr class="transition-colors hover:bg-muted/50">
                    <td class="py-1.5 pr-3">
                      <Button
                        variant="ghost"
                        class="h-auto min-h-11 justify-start px-2 py-1.5 text-left font-medium text-foreground"
                        onclick={() => setParams({ supplier: s.id })}>{s.name}</Button
                      >
                    </td>
                    <td class="py-3 pr-3 text-muted-foreground">{s.contactPerson ?? '—'}</td>
                    <td class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums"
                      >{s.phone ?? '—'}</td
                    >
                    <td class="max-w-72 py-3 pr-3 text-muted-foreground max-lg:hidden">
                      <span class="line-clamp-1">{cats(s)}</span>
                    </td>
                    <td class="py-3 text-right text-foreground tabular-nums"
                      >{s.purchaseOrderCount}</td
                    >
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label="Suppliers">
            {#each d.suppliers as s (s.id)}
              <li>
                <Button
                  variant="ghost"
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                  onclick={() => setParams({ supplier: s.id })}
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{s.name}</span
                    >
                    <span class="truncate text-xs text-muted-foreground"
                      >{[s.contactPerson, s.phone].filter(Boolean).join(' · ') || cats(s)}</span
                    >
                  </span>
                  <span class="shrink-0 text-xs text-muted-foreground tabular-nums"
                    >{s.purchaseOrderCount} PO{s.purchaseOrderCount === 1 ? '' : 's'}</span
                  >
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav
              class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
              aria-label="Pages"
            >
              <span class="tabular-nums" role="status">Page {pageNo}</span>
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  onclick={() => setParams({ page: String(pageNo - 1) })}
                  ><Icon name="chevron-left" size={16} />Previous</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo * PAGE_SIZE >= total}
                  onclick={() => setParams({ page: String(pageNo + 1) })}
                  >Next<Icon name="chevron-right" size={16} /></Button
                >
              </span>
            </nav>
          {/if}
        {/if}
      {/snippet}
    </SectionView>
  </div>

  {#if access.manageSuppliers}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button
        class="w-full"
        size="touch"
        onclick={() => {
          editing = null;
          formOpen = true;
        }}><Icon name="plus" size={16} />Add supplier</Button
      >
    </div>
    <SupplierFormDialog
      bind:open={formOpen}
      businessId={p.businessId}
      {client}
      supplier={editing}
      onSaved={(s) => {
        if (!editing) setParams({ supplier: s.id, status: null });
      }}
    />
  {/if}

  <Sheet.Root
    open={!!openId && openId !== 'new'}
    onOpenChange={(o) => {
      if (!o) setParams({ supplier: null });
    }}
  >
    <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
      {#if !one.data}<Sheet.Title class="sr-only">Supplier</Sheet.Title>{/if}
      <SectionView
        state={oneSection}
        noun="the supplier"
        level={3}
        onRetry={() => one.refetch()}
        retrying={one.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-3 p-6">
            <Skeleton class="h-7 w-48" /><Skeleton class="h-4 w-32" /><Skeleton
              class="mt-6 h-24 w-full"
            />
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(s)}
          <header class="flex flex-col gap-1 border-b px-6 pt-6 pb-5">
            <div class="flex flex-wrap items-center gap-2 pr-10">
              <Sheet.Title class="text-xl font-semibold tracking-tight text-foreground"
                >{s.name}</Sheet.Title
              >
              {#if s.status === 'inactive'}<Badge tone="neutral">Archived</Badge>{/if}
            </div>
            <Sheet.Description class="text-sm text-muted-foreground"
              >{s.purchaseOrderCount} purchase order{s.purchaseOrderCount === 1
                ? ''
                : 's'}</Sheet.Description
            >
            {#if access.manageSuppliers || access.managePurchasing}
              <div class="mt-3 flex flex-wrap gap-2">
                {#if access.managePurchasing && s.status === 'active'}
                  <Button
                    size="sm"
                    href={`${p.tenant}/inventory/purchase-orders/new?supplier=${s.id}`}
                    ><Icon name="plus" size={16} />New PO</Button
                  >
                {/if}
                {#if access.manageSuppliers}
                  <Button
                    size="sm"
                    variant="outline"
                    onclick={() => {
                      editing = s;
                      formOpen = true;
                    }}><Icon name="edit" size={16} />Edit</Button
                  >
                  {#if s.status === 'active'}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onclick={() => setStatus(s, 'inactive')}>Archive</Button
                    >
                  {:else}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onclick={() => setStatus(s, 'active')}>Restore</Button
                    >
                  {/if}
                  <Button
                    size="sm"
                    variant="destructive-ghost"
                    disabled={busy}
                    onclick={() => (confirmDelete = true)}>Delete</Button
                  >
                {/if}
              </div>
            {/if}
          </header>
          <div class="min-h-0 flex-1 divide-y overflow-y-auto px-6">
            {#if sheetError}
              <div class="py-4">
                <Alert tone="destructive">
                  {sheetError}
                  {#snippet actions()}
                    {#if offerArchive && s.status === 'active'}
                      <Button size="sm" variant="outline" onclick={() => setStatus(s, 'inactive')}
                        >Archive instead</Button
                      >
                    {/if}
                  {/snippet}
                </Alert>
              </div>
            {/if}
            <section aria-labelledby="sup-contact" class="py-4">
              <h3 id="sup-contact" class="mb-1 text-sm font-semibold text-foreground">Contact</h3>
              <dl class="divide-y">
                {@render row('Person', s.contactPerson)}
                <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-2.5 text-sm">
                  <dt class="text-muted-foreground">Phone</dt>
                  <dd>
                    {#if s.phone}
                      <Button
                        variant="link"
                        class="h-auto min-h-11 px-0 text-sm text-foreground tabular-nums"
                        href={`tel:${s.phone}`}>{s.phone}</Button
                      >
                    {:else}<span class="text-muted-foreground">—</span>{/if}
                  </dd>
                </div>
                <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-2.5 text-sm">
                  <dt class="text-muted-foreground">Email</dt>
                  <dd class="min-w-0">
                    {#if s.email}
                      <Button
                        variant="link"
                        class="h-auto min-h-11 max-w-full truncate px-0 text-sm text-foreground"
                        href={`mailto:${s.email}`}>{s.email}</Button
                      >
                    {:else}<span class="text-muted-foreground">—</span>{/if}
                  </dd>
                </div>
                {@render row('Address', s.address)}
              </dl>
            </section>
            <section aria-labelledby="sup-terms" class="py-4">
              <h3 id="sup-terms" class="mb-1 text-sm font-semibold text-foreground">Terms</h3>
              <dl class="divide-y">
                {@render row('Supplies', s.categories.length ? cats(s) : null)}
                {@render row('Payment terms', s.paymentTerms)}
                {@render row('GSTIN', s.taxId, true)}
                {@render row('Notes', s.notes)}
              </dl>
            </section>
            {#if access.purchaseOrders}
              <section aria-labelledby="sup-pos" class="py-4">
                <div class="mb-2 flex items-baseline justify-between gap-3">
                  <h3 id="sup-pos" class="text-sm font-semibold text-foreground">
                    Purchase orders
                  </h3>
                  {#if s.purchaseOrderCount > 10}
                    <Button
                      variant="link"
                      size="sm"
                      class="px-0"
                      href={`${p.tenant}/inventory/purchase-orders?status=all&supplier=${s.id}`}
                      >All {s.purchaseOrderCount}</Button
                    >
                  {/if}
                </div>
                <SectionView
                  state={posSection}
                  noun="its purchase orders"
                  level={3}
                  onRetry={() => pos.refetch()}
                  retrying={pos.isFetching}
                >
                  {#snippet loading()}<Skeleton class="h-16 w-full" />{/snippet}
                  {#snippet empty()}
                    <p class="text-sm text-muted-foreground">No purchase orders yet.</p>
                  {/snippet}
                  {#snippet data(list)}
                    <ul class="divide-y">
                      {#each list.orders as o (o.id)}
                        <li>
                          <Button
                            variant="ghost"
                            href={`${p.tenant}/inventory/purchase-orders/${o.id}`}
                            class="h-auto min-h-11 w-full justify-between gap-3 rounded-none px-0 py-2 text-left font-normal"
                          >
                            <span class="flex flex-col">
                              <span class="text-sm font-medium text-foreground tabular-nums"
                                >{o.orderNumber}</span
                              >
                              <span class="text-xs text-muted-foreground tabular-nums"
                                >{formatDateKey(o.orderDate)}{access.seeCost && o.totalAmount
                                  ? ` · ${formatMoney(o.totalAmount, p.currency)}`
                                  : ''}</span
                              >
                            </span>
                            <Badge tone={PO_STATUS_TONE[o.status]}>{poStatusLabel(o.status)}</Badge>
                          </Button>
                        </li>
                      {/each}
                    </ul>
                  {/snippet}
                </SectionView>
              </section>
            {/if}
          </div>

          <ConfirmDialog
            bind:open={confirmDelete}
            title="Delete {s.name}?"
            description="This removes the supplier for good. A supplier on a purchase order can only be archived."
            confirmLabel="Delete supplier"
            tone="destructive"
            {busy}
            onConfirm={() => remove(s)}
          />
        {/snippet}
      </SectionView>
    </Sheet.Content>
  </Sheet.Root>
{/if}
