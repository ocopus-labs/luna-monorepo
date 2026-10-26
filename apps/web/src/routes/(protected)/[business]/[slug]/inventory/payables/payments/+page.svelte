<script lang="ts">
  import {
    fetchSuppliers,
    fetchVendorPayments,
    formatDateKey,
    formatMoney,
    purchasingKeys,
    toSectionState,
    type VendorPayment,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    Field,
    Icon,
    Input,
    Select,
    Skeleton,
    Table,
    cn,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { VENDOR_PAYMENT_METHODS, type VendorPaymentMethod } from '@ocopus/domain/browser';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    isZero,
    paymentMethodLabel,
    paymentMethodOptions,
    paymentSourceLabel,
  } from '$lib/inventory/payables';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Vendor payments (RX-07), newest first: who was paid, how, from which
   * money account, and what is still an advance. Supplier, method, search
   * and "advances only" / "voided" (RX-07b) live in the URL. A row opens the
   * payment, where a manager can void it.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const supplierId = $derived(params.get('supplier') ?? '');
  const method = $derived<VendorPaymentMethod | ''>(
    VENDOR_PAYMENT_METHODS.find((x) => x === params.get('method')) ?? '',
  );
  const advance = $derived(params.get('advance') === '1');
  const voidedOnly = $derived(!advance && params.get('status') === 'voided');
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    ...(supplierId ? { supplierId } : {}),
    ...(method ? { method } : {}),
    ...(q ? { q } : {}),
    ...(advance ? { advance: true } : {}),
    ...(voidedOnly ? { status: 'voided' as const } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });
  const payments = createQuery(() => ({
    queryKey: purchasingKeys.vendorPayments(p?.businessId ?? '', filters),
    queryFn: () => fetchVendorPayments(client, p!.businessId, filters),
    enabled: !!p && !!access?.vendorPayments,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchVendorPayments>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!supplierId || !!method || !!q || advance || voidedOnly);
  const section = $derived(
    toSectionState(payments, { isEmpty: (d) => d.payments.length === 0 && !filtered }),
  );
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name })),
  ]);
  const methodOptions = $derived([
    { value: '', label: m.inv_pay_every_method() },
    ...paymentMethodOptions(),
  ]);
  const showOptions = $derived([
    { value: '', label: m.inv_pay_show_all_payments() },
    { value: '1', label: m.inv_pay_show_advances() },
    { value: 'voided', label: m.inv_pay_show_voided() },
  ]);
  /** "Show": advances only (`advance=1`) or voided only (`status=voided`). */
  function setShow(v: string) {
    const url = new URL(page.url);
    url.searchParams.delete('advance');
    url.searchParams.delete('status');
    if (v === '1') url.searchParams.set('advance', '1');
    if (v === 'voided') url.searchParams.set('status', 'voided');
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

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
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(payments.data?.total ?? 0);
  const money = (v: string, c: string) => formatMoney(v, c);
  const paymentHref = (r: VendorPayment) => `${p!.tenant}/inventory/payables/payments/${r.id}`;
  const backHref = $derived(p ? `${p.tenant}/inventory/payables` : '');
  const payHref = $derived(p ? `${p.tenant}/inventory/payables/pay` : '');
</script>

<svelte:head
  ><title>{m.inv_pay_payments()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.vendorPayments}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_pay_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <div class="flex flex-col gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        href={backHref}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.inv_tab_payables()}</Button
      >
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex flex-col gap-1">
          <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
            {m.inv_pay_payments()}
          </h1>
          <p class="text-sm text-muted-foreground">{m.inv_pay_payments_lead()}</p>
        </div>
        {#if access.recordPayment}
          <Button href={payHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_pay_record()}</Button
          >
        {/if}
      </div>
    </div>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.inv_pay_search_payments()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_pay_search_payments_placeholder()}
        />
      </Field.Root>
      {#if access.suppliers}
        <Select
          aria-label={m.inv_supplier()}
          value={supplierId}
          options={supplierOptions}
          onValueChange={(v) => setParam('supplier', v)}
          class="w-[calc(50%-0.375rem)] sm:w-56"
        />
      {/if}
      <Select
        aria-label={m.inv_pay_method()}
        value={method}
        options={methodOptions}
        onValueChange={(v) => setParam('method', v)}
        class="w-[calc(50%-0.375rem)] sm:w-44"
      />
      <Select
        aria-label={m.inv_pay_show()}
        value={advance ? '1' : voidedOnly ? 'voided' : ''}
        options={showOptions}
        onValueChange={setShow}
        class="w-full sm:w-48"
      />
    </div>

    <SectionView
      state={section}
      noun={m.inv_pay_payments_noun()}
      featureLabel={m.inv_title()}
      onRetry={() => payments.refetch()}
      retrying={payments.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-40" /><Skeleton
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
          title={m.inv_pay_payments_empty_title()}
          description={m.inv_pay_payments_empty_desc()}
        >
          {#snippet actions()}
            {#if access.recordPayment}
              <Button href={payHref}><Icon name="plus" size={16} />{m.inv_pay_record()}</Button>
            {/if}
          {/snippet}
        </EmptyState>
      {/snippet}
      {#snippet data(d)}
        {#if d.payments.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_pay_no_match()}
            <Button variant="link" class="px-1" href={`${p.tenant}/inventory/payables/payments`}
              >{m.inv_show_all()}</Button
            >
          </p>
        {:else}
          <Table.Root
            caption={m.inv_pay_payments()}
            rowNavigation
            class={cn('max-md:hidden', payments.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_pay_col_payment()}</Table.Head>
                <Table.Head>{m.inv_supplier()}</Table.Head>
                <Table.Head>{m.inv_pay_method()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.inv_pay_reference()}</Table.Head>
                <Table.Head numeric>{m.inv_pay_col_amount()}</Table.Head>
                <Table.Head numeric class="max-lg:hidden">{m.inv_pay_col_left()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.payments as r (r.id)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={paymentHref(r)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                      >{r.paymentNumber}</Button
                    >
                    <span class="block text-xs text-muted-foreground tabular-nums"
                      >{formatDateKey(r.paidOn)}</span
                    >
                    {#if r.status === 'voided'}
                      <Badge tone="destructive">{m.inv_pay_voided()}</Badge>
                    {/if}
                  </Table.Cell>
                  <Table.Cell>{r.supplier.name}</Table.Cell>
                  <Table.Cell class="text-muted-foreground">
                    {paymentMethodLabel(r.method)}
                    <span class="block text-xs">{paymentSourceLabel(r.paidFrom)}</span>
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground tabular-nums max-lg:hidden"
                    >{r.reference ?? '—'}</Table.Cell
                  >
                  <Table.Cell
                    numeric
                    class={r.status === 'voided'
                      ? 'text-muted-foreground line-through'
                      : 'font-medium'}>{money(r.amount, r.currency)}</Table.Cell
                  >
                  <Table.Cell numeric class="max-lg:hidden">
                    {#if isZero(r.unallocatedAmount)}
                      <span class="text-muted-foreground">—</span>
                    {:else}
                      <Badge tone="warning">{money(r.unallocatedAmount, r.currency)}</Badge>
                    {/if}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul
            class={cn('divide-y border-y md:hidden', payments.isFetching && 'opacity-70')}
            aria-label={m.inv_pay_payments()}
          >
            {#each d.payments as r (r.id)}
              <li>
                <Button
                  variant="ghost"
                  href={paymentHref(r)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{r.paymentNumber} · {r.supplier.name}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {r.status === 'voided' ? `${m.inv_pay_voided()} · ` : ''}{paymentMethodLabel(
                        r.method,
                      )} · {formatDateKey(r.paidOn)}{isZero(r.unallocatedAmount)
                        ? ''
                        : ` · ${m.inv_pay_advance_left({ amount: money(r.unallocatedAmount, r.currency) })}`}
                    </span>
                  </span>
                  <span
                    class={[
                      'shrink-0 text-sm tabular-nums',
                      r.status === 'voided'
                        ? 'text-muted-foreground line-through'
                        : 'text-foreground',
                    ]}>{money(r.amount, r.currency)}</span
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

  {#if access.recordPayment}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="touch" href={payHref}
        ><Icon name="plus" size={16} />{m.inv_pay_record()}</Button
      >
    </div>
  {/if}
{/if}
