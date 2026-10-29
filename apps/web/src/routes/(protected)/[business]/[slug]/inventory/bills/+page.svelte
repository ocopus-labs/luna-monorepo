<script lang="ts">
  import {
    dateKey,
    exportPurchaseRegisterCsv,
    fetchPurchaseBills,
    fetchSuppliers,
    formatDateKey,
    formatMoney,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    type PurchaseBill,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    cn,
    Dialog,
    EmptyState,
    Field,
    Icon,
    Input,
    PageHeader,
    Select,
    Skeleton,
    Table,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { BILL_STATUS_TONE, BILL_TABS, billStatusLabel } from '$lib/inventory/bills';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { saveFile } from '$lib/files/save';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Purchase bills (RX-05): suppliers' invoices entered against goods
   * receipts, newest first, with the 3-way match (held bills wait for an
   * owner), the total owed and when it falls due. Status, supplier and
   * search live in the URL. The purchase register downloads as CSV.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const status = $derived<'' | 'held' | 'posted' | 'cancelled'>(
    (['held', 'posted', 'cancelled'] as const).find((s) => s === params.get('status')) ?? '',
  );
  const supplierId = $derived(params.get('supplier') ?? '');
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    ...(status ? { status } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const bills = createQuery(() => ({
    queryKey: purchasingKeys.bills(p?.businessId ?? '', filters),
    queryFn: () => fetchPurchaseBills(client, p!.businessId, filters),
    enabled: !!p && !!access?.purchaseBills,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPurchaseBills>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!status || !!supplierId || !!q);
  const section = $derived(
    toSectionState(bills, { isEmpty: (d) => d.bills.length === 0 && !filtered }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const statusOptions = $derived(BILL_TABS.map((t) => ({ value: t.id, label: t.label() })));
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

  const detail = (b: PurchaseBill) => `${p!.tenant}/inventory/bills/${b.id}`;
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(bills.data?.total ?? 0);
  const newHref = $derived(p ? `${p.tenant}/inventory/bills/new` : '');

  // Purchase register: supplier invoice dates from..to, as CSV.
  let registerOpen = $state(false);
  let from = $state('');
  let to = $state('');
  let registerStatus = $state<'posted' | 'all'>('posted');
  let exporting = $state(false);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  function openRegister() {
    to = today;
    from = `${today.slice(0, 8)}01`;
    registerOpen = true;
  }
  const rangeError = $derived(
    !from || !to || from > to ? m.err_purchase_bill_range_invalid() : null,
  );
  async function downloadRegister(event: SubmitEvent) {
    event.preventDefault();
    if (!p || exporting || rangeError) return;
    exporting = true;
    try {
      const blob = await exportPurchaseRegisterCsv(client, p.businessId, {
        from,
        to,
        status: registerStatus,
      });
      const name = `purchase-register-${from}-to-${to}.csv`;
      await saveFile(blob, name);
      toast.success(m.inv_export_ready(), { description: name });
      registerOpen = false;
    } catch (e) {
      toast.error(m.inv_bill_register_error(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }
</script>

<svelte:head
  ><title>{m.inv_tab_bills()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#snippet statusBadge(b: PurchaseBill)}
  <Badge tone={BILL_STATUS_TONE[b.status]}>{billStatusLabel(b.status)}</Badge>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseBills}
  <PageHeader title={m.inv_tab_bills()} description={m.inv_bill_lead()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="bills" />{/snippet}
  </PageHeader>
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="purchasing" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_po_off_body()
        : m.inv_bill_forbidden({ business: p.businessName })}
      href={featureHref}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_bills()} description={m.inv_bill_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="bills" />{/snippet}
      {#snippet actions()}
        {#if access.purchaseRegister}
          <Button variant="outline" onclick={openRegister}
            ><Icon name="download" size={16} />{m.inv_bill_register()}</Button
          >
        {/if}
        {#if access.enterBill}
          <Button href={newHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_bill_new()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.inv_bill_search()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_bill_search_placeholder()}
        />
      </Field.Root>
      <Select
        aria-label={m.inv_bill_col_status()}
        value={status}
        options={statusOptions}
        onValueChange={(v) => setParam('status', v)}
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
      noun={m.inv_bill_noun()}
      featureLabel={m.inv_title()}
      {featureHref}
      onRetry={() => bills.refetch()}
      retrying={bills.isFetching}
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
          icon="receipts"
          align="start"
          title={m.inv_bill_empty_title()}
          description={m.inv_bill_empty_desc()}
        >
          {#snippet actions()}
            {#if access.enterBill}
              <Button href={newHref}><Icon name="plus" size={16} />{m.inv_bill_new()}</Button>
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.bills.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_bill_no_match()}
            <Button variant="link" class="px-1" href={`${p.tenant}/inventory/bills`}
              >{m.inv_show_all()}</Button
            >
          </p>
        {:else}
          <Table.Root
            caption={m.inv_bill_caption()}
            rowNavigation
            class={cn('max-md:hidden', bills.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_bill_col_number()}</Table.Head>
                <Table.Head>{m.inv_supplier()}</Table.Head>
                <Table.Head>{m.inv_bill_col_invoice()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_bill_col_grns()}</Table.Head>
                <Table.Head>{m.inv_bill_col_status()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_bill_col_due()}</Table.Head>
                <Table.Head numeric>{m.inv_bill_col_total()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.bills as b (b.id)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={detail(b)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                      >{b.billNumber}</Button
                    >
                  </Table.Cell>
                  <Table.Cell>{b.supplier.name}</Table.Cell>
                  <Table.Cell class="text-muted-foreground tabular-nums"
                    >{m.inv_grn_invoice_dated({
                      number: b.supplierInvoiceNo,
                      date: formatDateKey(b.supplierInvoiceDate),
                    })}</Table.Cell
                  >
                  <Table.Cell class="text-muted-foreground tabular-nums max-lg:hidden"
                    >{b.grnNumbers.join(', ')}</Table.Cell
                  >
                  <Table.Cell>{@render statusBadge(b)}</Table.Cell>
                  <Table.Cell class="text-muted-foreground tabular-nums max-lg:hidden"
                    >{formatDateKey(b.dueDate)}</Table.Cell
                  >
                  <Table.Cell numeric class="font-medium"
                    >{formatMoney(b.totalAmount, p.currency)}</Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul
            class={cn('divide-y border-y md:hidden', bills.isFetching && 'opacity-70')}
            aria-label={m.inv_tab_bills()}
          >
            {#each d.bills as b (b.id)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(b)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{b.billNumber} · {b.supplier.name}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {b.supplierInvoiceNo} · {billStatusLabel(b.status)} · {m.inv_bill_due_on({
                        date: formatDateKey(b.dueDate),
                      })}
                    </span>
                  </span>
                  <span class="shrink-0 text-sm text-foreground tabular-nums"
                    >{formatMoney(b.totalAmount, p.currency)}</span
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

  {#if access.enterBill}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={newHref}
        ><Icon name="plus" size={16} />{m.inv_bill_new()}</Button
      >
    </div>
  {/if}

  <Dialog.Root bind:open={registerOpen}>
    <Dialog.Content class="max-w-md">
      <form class="flex flex-col gap-5" onsubmit={downloadRegister} novalidate>
        <Dialog.Header>
          <Dialog.Title>{m.inv_bill_register()}</Dialog.Title>
          <Dialog.Description>{m.inv_bill_register_desc()}</Dialog.Description>
        </Dialog.Header>
        <div class="grid grid-cols-2 gap-3">
          <Field.Root invalid={!!rangeError}>
            <Field.Label>{m.inv_bill_register_from()}</Field.Label>
            <Input type="date" bind:value={from} max={today} class="h-12" />
          </Field.Root>
          <Field.Root invalid={!!rangeError}>
            <Field.Label>{m.inv_bill_register_to()}</Field.Label>
            <Input type="date" bind:value={to} max={today} class="h-12" />
            <Field.Error message={rangeError ?? undefined} />
          </Field.Root>
        </div>
        <Field.Root>
          <Field.Label>{m.inv_bill_register_which()}</Field.Label>
          <Select
            bind:value={registerStatus}
            options={[
              { value: 'posted', label: m.inv_bill_register_posted() },
              { value: 'all', label: m.inv_bill_register_all() },
            ]}
          />
        </Field.Root>
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (registerOpen = false)}
            >{m.common_cancel()}</Button
          >
          <Button type="submit" size="touch" loading={exporting} disabled={!!rangeError}
            >{#if !exporting}<Icon
                name="download"
                size={16}
              />{/if}{m.inv_bill_register_download()}</Button
          >
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
{/if}
