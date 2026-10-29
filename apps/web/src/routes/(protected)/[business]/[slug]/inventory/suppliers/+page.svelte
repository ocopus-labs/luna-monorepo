<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    ApiError,
    dateKey,
    deleteSupplier,
    exportSuppliersCsv,
    fetchPurchaseOrders,
    fetchSupplier,
    fetchSupplierBank,
    fetchSuppliers,
    formatDateKey,
    formatMoney,
    invalidatePurchasing,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    updateSupplier,
    type Supplier,
    type SupplierBankDetails,
  } from '@ocopus/client-core';
  import { findIndianState } from '@ocopus/domain/browser';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    cn,
    ConfirmDialog,
    EmptyState,
    Field,
    Icon,
    Input,
    PageHeader,
    PageTabs,
    Sheet,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { saveFile } from '$lib/files/save';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel } from '$lib/inventory/format';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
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
      toast.success(
        next === 'inactive'
          ? m.inv_toast_archived({ name: s.name })
          : m.inv_toast_restored({ name: s.name }),
      );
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
      toast.success(m.inv_toast_deleted({ name: s.name }));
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
      label: m.inv_active(),
      current: status === 'active',
    },
    {
      href: `?status=archived${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      label: m.inv_archived(),
      current: status === 'inactive',
    },
  ]);
  let exporting = $state(false);
  async function exportCsv() {
    if (!p || exporting) return;
    exporting = true;
    try {
      const blob = await exportSuppliersCsv(client, p.businessId, { status });
      const name = `suppliers-${dateKey(Date.now(), { timeZone: p.timezone })}.csv`;
      await saveFile(blob, name);
      toast.success(m.inv_export_ready(), { description: name });
    } catch (e) {
      toast.error(m.inv_export_suppliers_error(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }

  // Bank details: fetched only on "Show", held in memory, dropped on close.
  let bank = $state<SupplierBankDetails | null | undefined>(undefined);
  let bankBusy = $state(false);
  let bankError = $state<string | null>(null);
  async function showBank(id: string) {
    bankBusy = true;
    bankError = null;
    try {
      const got = await fetchSupplierBank(client, p!.businessId, id);
      // The sheet may have moved to another supplier while this was in flight:
      // never show one supplier's account under another's name.
      if (openId === id) bank = got;
    } catch (e) {
      if (openId === id) bankError = toPresentedError(e).message;
    } finally {
      bankBusy = false;
    }
  }
  $effect(() => {
    void openId;
    void formOpen;
    bank = undefined;
    bankError = null;
  });

  const stateName = (code: string | null | undefined) =>
    code ? `${findIndianState(code)?.name ?? code} (${code})` : null;
  const addressLine = (s: Supplier) =>
    [
      s.address,
      [s.city, s.pincode].filter(Boolean).join(' '),
      s.stateCode ? findIndianState(s.stateCode)?.name : null,
    ]
      .filter(Boolean)
      .join(', ') || null;

  const cats = (s: Supplier) =>
    s.categories.length ? s.categories.map(categoryLabel).join(', ') : '—';
  const total = $derived(list.data?.total ?? 0);
</script>

<svelte:head
  ><title>{m.inv_tab_suppliers()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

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
  <PageHeader title={m.inv_tab_suppliers()} description={m.inv_suppliers_lead_short()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="suppliers" />{/snippet}
  </PageHeader>
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? m.inv_off_title()
        : m.inv_suppliers_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_off_body_short()
        : m.inv_po_forbidden_body({ business: p.businessName })}
      href={featureHref}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_suppliers()} description={m.inv_supplier_form_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="suppliers" />{/snippet}
      {#snippet actions()}
        {#if access.exportSuppliers}
          <Button variant="outline" loading={exporting} onclick={exportCsv}
            ><Icon name="download" size={16} />{m.inv_export()}</Button
          >
        {/if}
        {#if access.manageSuppliers}
          <Button
            class="max-sm:hidden"
            onclick={() => {
              editing = null;
              formOpen = true;
            }}><Icon name="plus" size={16} />{m.inv_add_supplier()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <div class="flex flex-wrap items-end justify-between gap-3">
      <PageTabs label={m.inv_supplier_status()} {tabs} />
      <Field.Root class="w-full sm:w-72">
        <Field.Label class="sr-only">{m.inv_search_suppliers()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_suppliers_search_placeholder()}
        />
      </Field.Root>
    </div>

    <SectionView
      state={section}
      noun={m.inv_noun_suppliers()}
      featureLabel={m.inv_title()}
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
          title={m.inv_no_suppliers_yet()}
          description={m.inv_suppliers_empty_desc({ vertical: businessVertical() })}
        >
          {#snippet actions()}
            {#if access.manageSuppliers}
              <Button
                onclick={() => {
                  editing = null;
                  formOpen = true;
                }}><Icon name="plus" size={16} />{m.inv_add_supplier()}</Button
              >
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.suppliers.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {q
              ? m.inv_suppliers_no_match({ q })
              : status === 'inactive'
                ? m.inv_suppliers_none_archived()
                : m.inv_suppliers_none()}
          </p>
        {:else}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn('w-full border-collapse text-[0.875rem]', list.isFetching && 'opacity-70')}
            >
              <caption class="sr-only">{m.inv_tab_suppliers()}</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">{m.common_name()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.inv_contact()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium">{m.common_phone()}</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-lg:hidden">{m.inv_supplies()}</th
                  >
                  <th scope="col" class="py-2 text-right font-medium">{m.inv_pos_header()}</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.suppliers as s (s.id)}
                  <tr class="transition-colors hover:bg-muted/50">
                    <td class="py-1.5 pr-3">
                      <Button
                        variant="ghost"
                        class="h-auto min-h-11 justify-start px-2 py-1.5 text-left font-medium text-foreground"
                        onclick={() => setParams({ supplier: s.id })}
                        ><span class="flex flex-col items-start"
                          ><span class="flex items-center gap-2"
                            >{s.name}{#if s.brandSupplierId}<Badge tone="info"
                                >{m.inv_supplier_brand_badge()}</Badge
                              >{/if}</span
                          >{#if s.code}<span
                              class="font-mono text-xs font-normal text-muted-foreground"
                              >{s.code}</span
                            >{/if}</span
                        ></Button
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
          <ul class="divide-y border-y md:hidden" aria-label={m.inv_tab_suppliers()}>
            {#each d.suppliers as s (s.id)}
              <li>
                <Button
                  variant="ghost"
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                  onclick={() => setParams({ supplier: s.id })}
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span
                      class="flex min-w-0 items-center gap-2 text-[0.9375rem] font-medium text-foreground"
                      ><span class="truncate">{s.name}</span>{#if s.brandSupplierId}<Badge
                          tone="info"
                          class="shrink-0">{m.inv_supplier_brand_badge()}</Badge
                        >{/if}</span
                    >
                    <span class="truncate text-xs text-muted-foreground"
                      >{[s.contactPerson, s.phone].filter(Boolean).join(' · ') || cats(s)}</span
                    >
                  </span>
                  <span class="shrink-0 text-xs text-muted-foreground tabular-nums"
                    >{m.inv_po_count({ count: s.purchaseOrderCount })}</span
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
              <span class="tabular-nums" role="status">{m.inv_page_n({ page: pageNo })}</span>
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  onclick={() => setParams({ page: String(pageNo - 1) })}
                  ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo * PAGE_SIZE >= total}
                  onclick={() => setParams({ page: String(pageNo + 1) })}
                  >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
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
        }}><Icon name="plus" size={16} />{m.inv_add_supplier()}</Button
      >
    </div>
    <SupplierFormDialog
      bind:open={formOpen}
      businessId={p.businessId}
      {client}
      currency={p.currency}
      supplier={editing}
      brandManaged={!!editing?.brandManaged}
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
      {#if !one.data}<Sheet.Title class="sr-only">{m.inv_supplier()}</Sheet.Title>{/if}
      <SectionView
        state={oneSection}
        noun={m.inv_noun_the_supplier()}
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
              {#if s.status === 'inactive'}<Badge tone="neutral">{m.inv_archived()}</Badge>{/if}
              {#if s.brandSupplierId}<Badge tone="info">{m.inv_supplier_brand_badge()}</Badge>{/if}
            </div>
            <Sheet.Description class="text-sm text-muted-foreground"
              >{s.code ? `${s.code} · ` : ''}{m.inv_purchase_order_count({
                count: s.purchaseOrderCount,
              })}</Sheet.Description
            >
            {#if access.manageSuppliers || access.managePurchasing}
              <div class="mt-3 flex flex-wrap gap-2">
                {#if access.managePurchasing && s.status === 'active'}
                  <Button
                    size="sm"
                    href={`${p.tenant}/inventory/purchase-orders/new?supplier=${s.id}`}
                    ><Icon name="plus" size={16} />{m.inv_new_po()}</Button
                  >
                {/if}
                {#if access.manageSuppliers}
                  <Button
                    size="sm"
                    variant="outline"
                    onclick={() => {
                      editing = s;
                      formOpen = true;
                    }}><Icon name="edit" size={16} />{m.common_edit()}</Button
                  >
                  {#if s.status === 'active'}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onclick={() => setStatus(s, 'inactive')}>{m.inv_archive()}</Button
                    >
                  {:else}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onclick={() => setStatus(s, 'active')}>{m.inv_restore()}</Button
                    >
                  {/if}
                  <Button
                    size="sm"
                    variant="destructive-ghost"
                    disabled={busy}
                    onclick={() => (confirmDelete = true)}>{m.common_delete()}</Button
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
                        >{m.inv_archive_instead()}</Button
                      >
                    {/if}
                  {/snippet}
                </Alert>
              </div>
            {/if}
            <section aria-labelledby="sup-contact" class="py-4">
              <h3 id="sup-contact" class="mb-1 text-sm font-semibold text-foreground">
                {m.inv_contact()}
              </h3>
              <dl class="divide-y">
                {@render row(m.inv_person(), s.contactPerson)}
                <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-2.5 text-sm">
                  <dt class="text-muted-foreground">{m.common_phone()}</dt>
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
                  <dt class="text-muted-foreground">{m.inv_email()}</dt>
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
                {@render row(m.inv_address(), addressLine(s))}
              </dl>
            </section>
            <section aria-labelledby="sup-terms" class="py-4">
              <h3 id="sup-terms" class="mb-1 text-sm font-semibold text-foreground">
                {m.inv_terms()}
              </h3>
              <dl class="divide-y">
                {@render row(m.inv_supplies(), s.categories.length ? cats(s) : null)}
                {@render row(
                  m.inv_credit_days(),
                  s.creditDays != null ? m.inv_credit_days_n({ count: s.creditDays }) : null,
                )}
                {@render row(m.inv_payment_terms(), s.paymentTerms)}
                {@render row(m.inv_notes(), s.notes)}
              </dl>
            </section>
            <section aria-labelledby="sup-identity" class="py-4">
              <h3 id="sup-identity" class="mb-1 text-sm font-semibold text-foreground">
                {m.inv_identity()}
              </h3>
              <dl class="divide-y">
                {@render row(m.inv_gstin(), s.taxId, true)}
                {@render row(m.inv_pan(), s.pan, true)}
                {@render row(m.inv_state(), stateName(s.stateCode))}
              </dl>
            </section>
            {#if s.openingBalance !== null}
              <section aria-labelledby="sup-money" class="py-4">
                <h3 id="sup-money" class="mb-1 text-sm font-semibold text-foreground">
                  {m.inv_money()}
                </h3>
                <dl class="divide-y">
                  {@render row(
                    m.inv_opening_balance(),
                    s.openingBalanceOn
                      ? m.inv_opening_balance_as_of({
                          amount: formatMoney(
                            s.openingBalance,
                            s.openingBalanceCurrency ?? p.currency,
                          ),
                          date: formatDateKey(s.openingBalanceOn),
                        })
                      : formatMoney(s.openingBalance, s.openingBalanceCurrency ?? p.currency),
                  )}
                  <div class="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 py-2.5 text-sm">
                    <dt class="text-muted-foreground">{m.inv_bank_details()}</dt>
                    <dd class="flex min-w-0 flex-col items-start gap-2">
                      {#if !s.bankAccountLast4}
                        <span class="text-muted-foreground">{m.inv_bank_none()}</span>
                      {:else if bank}
                        <dl
                          class="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1"
                          data-private
                        >
                          {#if bank.holder}
                            <dt class="text-muted-foreground">{m.inv_bank_holder()}</dt>
                            <dd class="text-foreground">{bank.holder}</dd>
                          {/if}
                          <dt class="text-muted-foreground">{m.inv_bank_account()}</dt>
                          <dd class="font-mono text-foreground tabular-nums">
                            {bank.accountNumber}
                          </dd>
                          <dt class="text-muted-foreground">{m.inv_bank_ifsc()}</dt>
                          <dd class="font-mono text-foreground">{bank.ifsc}</dd>
                        </dl>
                        <Button
                          size="sm"
                          variant="ghost"
                          class="px-0"
                          onclick={() => (bank = undefined)}>{m.inv_bank_hide()}</Button
                        >
                      {:else}
                        <span class="text-foreground tabular-nums"
                          >{m.inv_bank_ending({ last4: s.bankAccountLast4 })}</span
                        >
                        {#if access.supplierBank}
                          <Button
                            size="sm"
                            variant="outline"
                            loading={bankBusy}
                            onclick={() => showBank(s.id)}>{m.inv_bank_show()}</Button
                          >
                        {/if}
                        {#if bankError}
                          <p class="text-sm text-destructive" role="alert">
                            {m.inv_bank_error()}: {bankError}
                          </p>
                        {/if}
                      {/if}
                    </dd>
                  </div>
                </dl>
              </section>
            {/if}
            {#if access.purchaseOrders}
              <section aria-labelledby="sup-pos" class="py-4">
                <div class="mb-2 flex items-baseline justify-between gap-3">
                  <h3 id="sup-pos" class="text-sm font-semibold text-foreground">
                    {m.inv_purchase_orders_back()}
                  </h3>
                  {#if s.purchaseOrderCount > 10}
                    <Button
                      variant="link"
                      size="sm"
                      class="px-0"
                      href={`${p.tenant}/inventory/purchase-orders?status=all&supplier=${s.id}`}
                      >{m.inv_all_n({ count: s.purchaseOrderCount })}</Button
                    >
                  {/if}
                </div>
                <SectionView
                  state={posSection}
                  noun={m.inv_noun_its_purchase_orders()}
                  level={3}
                  onRetry={() => pos.refetch()}
                  retrying={pos.isFetching}
                >
                  {#snippet loading()}<Skeleton class="h-16 w-full" />{/snippet}
                  {#snippet empty()}
                    <p class="text-sm text-muted-foreground">{m.inv_no_purchase_orders_yet()}</p>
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
            title={m.inv_supplier_delete_title({ name: s.name })}
            description={m.inv_supplier_delete_desc()}
            confirmLabel={m.inv_delete_supplier()}
            tone="destructive"
            {busy}
            onConfirm={() => remove(s)}
          />
        {/snippet}
      </SectionView>
    </Sheet.Content>
  </Sheet.Root>
{/if}
