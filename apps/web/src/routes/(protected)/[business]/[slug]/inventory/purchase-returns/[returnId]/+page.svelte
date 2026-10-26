<script lang="ts">
  import {
    fetchDebitNotePdf,
    fetchPurchaseReturn,
    formatDateKey,
    formatMoney,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    type PurchaseReturn,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Badge, Button, Icon, Skeleton, Table } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { trimQty } from '$lib/inventory/purchasing';
  import { returnKindLabel, returnReasonLabel, sumMoney } from '$lib/inventory/returns';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { saveFile } from '$lib/files/save';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One purchase return (RX-06): the debit note as issued, the bill it is
   * against, each line from stock or damaged on receipt, the tax heads and
   * the input tax reversed, and how its value was booked (out of stock at
   * cost, the rest to the purchase price variance account). A debit note
   * stands once issued: no edit, no cancel. The PDF is what goes to the
   * supplier.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const returnId = $derived(page.params.returnId ?? '');

  const ret = createQuery(() => ({
    queryKey: purchasingKeys.purchaseReturn(p?.businessId ?? '', returnId),
    queryFn: () => fetchPurchaseReturn(client, p!.businessId, returnId),
    enabled: !!p && !!access?.purchaseReturns && !!returnId,
  }));
  const section = $derived(toSectionState(ret, { isEmpty: () => false }));
  const money = (v: string | null | undefined) => (v ? formatMoney(v, p!.currency) : '—');

  let pdfBusy = $state(false);
  let pdfError = $state<string | null>(null);
  async function downloadPdf(r: PurchaseReturn) {
    if (!p || pdfBusy) return;
    pdfBusy = true;
    pdfError = null;
    try {
      const blob = await fetchDebitNotePdf(client, p.businessId, r.id);
      await saveFile(blob, `${r.debitNoteNumber.replace(/[^A-Za-z0-9-]/g, '-')}.pdf`);
    } catch (e) {
      pdfError = toPresentedError(e).message;
    } finally {
      pdfBusy = false;
    }
  }
</script>

<svelte:head
  ><title
    >{ret.data?.debitNoteNumber ?? m.inv_tab_returns()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseReturns}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_ret_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/inventory/purchase-returns`}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.inv_tab_returns()}</Button
    >
    <SectionView
      state={section}
      noun={m.inv_ret_noun_one()}
      featureLabel={m.inv_title()}
      onRetry={() => ret.refetch()}
      retrying={ret.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <div class="flex flex-col gap-2">
            <Skeleton class="h-9 w-56" /><Skeleton class="h-4 w-72" />
          </div>
          <div class="grid gap-4 sm:grid-cols-4">
            {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10" />{/each}
          </div>
          <div class="divide-y border-y">
            {#each [0, 1, 2] as i (i)}
              <div class="flex items-center gap-4 py-4">
                <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-24" />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(r)}
        <div class="flex flex-col gap-10">
          <header class="flex flex-wrap items-end justify-between gap-4">
            <div class="flex flex-col gap-1.5">
              <div class="flex flex-wrap items-center gap-3">
                <h1
                  class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
                >
                  {r.debitNoteNumber}
                </h1>
                <Badge tone="outline">{returnKindLabel(r.kind)}</Badge>
              </div>
              <p class="text-sm text-muted-foreground">
                {m.inv_ret_detail_lead({
                  supplier: r.supplier.name,
                  date: formatDateKey(r.debitNoteDate),
                  reason: returnReasonLabel(r.reasonCode),
                  by: r.createdBy,
                })}
              </p>
              {#if r.bill}
                <p class="text-sm text-muted-foreground tabular-nums">
                  {m.inv_ret_against({
                    invoice: r.againstInvoiceNo ?? '',
                    date: r.againstInvoiceDate ? formatDateKey(r.againstInvoiceDate) : '—',
                  })}
                  {#if access.purchaseBills}
                    <Button
                      variant="link"
                      class="h-auto min-h-11 px-1"
                      href={`${p.tenant}/inventory/bills/${r.bill.id}`}>{r.bill.billNumber}</Button
                    >
                  {:else}
                    · {r.bill.billNumber}
                  {/if}
                </p>
              {/if}
            </div>
            <Button variant="outline" size="touch" loading={pdfBusy} onclick={() => downloadPdf(r)}
              >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_ret_pdf()}</Button
            >
          </header>
          {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}
          {#if r.note}<p class="text-sm text-muted-foreground">{r.note}</p>{/if}

          <dl class="grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_ret_col_total()}</dt>
              <dd class="text-lg font-semibold text-foreground tabular-nums">
                {money(r.totalAmount)}
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_bill_taxable()}</dt>
              <dd class="text-foreground tabular-nums">{money(r.taxableAmount)}</dd>
            </div>
            {#if r.supplyType}
              <div class="flex flex-col gap-1">
                <dt class="text-muted-foreground">
                  {r.supplyType === 'inter' ? m.inv_bill_igst() : m.inv_bill_cgst_sgst()}
                </dt>
                <dd class="text-foreground tabular-nums">
                  {r.supplyType === 'inter'
                    ? money(r.igstAmount)
                    : `${money(r.cgstAmount)} + ${money(r.sgstAmount)}`}
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-muted-foreground">{m.inv_ret_itc_reversed()}</dt>
                <dd class="text-foreground tabular-nums">
                  {money(sumMoney(r.itcReversalCgst, r.itcReversalSgst, r.itcReversalIgst))}
                </dd>
              </div>
            {/if}
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_ret_stock_value()}</dt>
              <dd class="text-foreground tabular-nums">{money(r.stockValue)}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_ret_variance_account()}</dt>
              <dd class="text-foreground tabular-nums">{money(r.varianceAccountAmount)}</dd>
            </div>
          </dl>
          {#if !r.supplyType}
            <p class="text-sm text-muted-foreground">{m.inv_ret_no_gst()}</p>
          {/if}

          <section aria-labelledby="ret-lines" class="flex flex-col gap-3">
            <h2 id="ret-lines" class="text-base font-semibold text-foreground">
              {m.inv_ret_lines()}
            </h2>
            <Table.Root caption={m.inv_ret_lines()} class="max-md:hidden">
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.inv_grn_col_item()}</Table.Head>
                  <Table.Head numeric>{m.inv_grn_col_qty()}</Table.Head>
                  <Table.Head numeric>{m.inv_bill_col_price()}</Table.Head>
                  <Table.Head numeric>{m.inv_bill_taxable()}</Table.Head>
                  <Table.Head numeric class="max-lg:hidden">{m.inv_bill_col_gst()}</Table.Head>
                  <Table.Head numeric class="max-lg:hidden">{m.inv_ret_stock_value()}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each r.lines as l (l.id)}
                  <Table.Row>
                    <Table.Cell>
                      <span class="flex flex-col gap-0.5">
                        <span>{l.description}</span>
                        <span class="text-xs text-muted-foreground"
                          >{l.source === 'damaged'
                            ? m.inv_ret_source_damaged()
                            : m.inv_ret_source_stock()}{#if r.supplyType && !l.itcReversed}
                            · {m.inv_ret_itc_not_claimed()}{/if}</span
                        >
                      </span>
                    </Table.Cell>
                    <Table.Cell numeric>{trimQty(l.qty)} {l.unit ?? ''}</Table.Cell>
                    <Table.Cell numeric>{money(l.unitPrice)}</Table.Cell>
                    <Table.Cell numeric class="font-medium">{money(l.taxableValue)}</Table.Cell>
                    <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                      >{trimQty(l.gstRate)} %</Table.Cell
                    >
                    <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                      >{money(l.stockValue)}</Table.Cell
                    >
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            <ul class="divide-y border-y md:hidden" aria-label={m.inv_ret_lines()}>
              {#each r.lines as l (l.id)}
                <li class="flex flex-col gap-1.5 py-3">
                  <div class="flex items-start justify-between gap-3">
                    <span class="font-medium text-foreground">{l.description}</span>
                    <span class="shrink-0 tabular-nums">{money(l.taxableValue)}</span>
                  </div>
                  <span class="text-xs text-muted-foreground tabular-nums">
                    {l.source === 'damaged' ? m.inv_ret_source_damaged() : m.inv_ret_source_stock()}
                    · {trimQty(l.qty)}
                    {l.unit ?? ''} × {money(l.unitPrice)} · {trimQty(l.gstRate)} %
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}
