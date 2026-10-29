<script lang="ts">
  import {
    fetchDebitNotePdf,
    fetchPurchaseReturn,
    formatDateKey,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    unitLabel,
    type PurchaseReturn,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    DataTable,
    FactList,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    StatusBadge,
    TableSkeleton,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { trimQty } from '$lib/inventory/purchasing';
  import { returnKindLabel, returnReasonLabel, sumMoney } from '$lib/inventory/returns';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { isZero } from '$lib/inventory/payables';
  import { saveFile } from '$lib/files/save';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One purchase return (RX-06): the debit note as issued, the bill it is
   * against, each line from stock or damaged on receipt, the tax heads and
   * the input tax reversed, and how its value was booked (out of stock at
   * cost, the rest to the purchase price variance account). A debit note
   * stands once issued: no edit, no cancel. The PDF is what goes to the
   * supplier. UI-4c Detail: PageHeader (PDF is the one action), FactList,
   * the lines on the shared DataTable.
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

  const r = $derived(ret.data);
  const short = (v: string | null | undefined) =>
    v ? (moneyText(v, p!.currency)?.short ?? '') : '';
  const backHref = $derived(p ? `${p.tenant}/inventory/purchase-returns` : '');
  function facts(x: PurchaseReturn): Fact[] {
    const itc = sumMoney(x.itcReversalCgst, x.itcReversalSgst, x.itcReversalIgst);
    const gst = x.supplyType
      ? x.supplyType === 'inter'
        ? m.inv_u4_bill_igst_sub({ amount: short(x.igstAmount) })
        : m.inv_u4_bill_cgst_sgst_sub({ cgst: short(x.cgstAmount), sgst: short(x.sgstAmount) })
      : m.inv_ret_no_gst();
    const out: Fact[] = [
      {
        id: 'total',
        label: m.inv_ret_col_total(),
        value: short(x.totalAmount),
        exact: moneyText(x.totalAmount, p!.currency)?.exact,
        sub: m.inv_u4_bill_taxable_sub({ taxable: short(x.taxableAmount), gst }),
      },
      {
        id: 'reason',
        label: m.inv_ret_col_reason(),
        value: returnReasonLabel(x.reasonCode),
        sub: returnKindLabel(x.kind),
      },
    ];
    if (x.supplyType)
      out.push({ id: 'itc', label: m.inv_ret_itc_reversed(), value: short(itc) || short('0') });
    out.push({
      id: 'stock',
      label: m.inv_ret_stock_value(),
      value: short(x.stockValue),
      sub: isZero(x.varianceAccountAmount)
        ? null
        : m.inv_u4_ret_variance_sub({ amount: short(x.varianceAccountAmount) }),
    });
    return out;
  }
  type Line = PurchaseReturn['lines'][number];
  const columns: ColumnDef<Line>[] = [
    textColumn<Line>({
      id: 'item',
      header: m.inv_grn_col_item(),
      primary: true,
      value: (l) => l.description,
      sub: (l) =>
        `${l.source === 'damaged' ? m.inv_ret_source_damaged() : m.inv_ret_source_stock()}${
          r?.supplyType && !l.itcReversed ? ` · ${m.inv_ret_itc_not_claimed()}` : ''
        }`,
      def: { size: 300, enableSorting: false },
    }),
    textColumn<Line>({
      id: 'qty',
      header: m.inv_grn_col_qty(),
      value: (l) => `${trimQty(l.qty)} ${l.unit ? unitLabel(l.unit) : ''}`,
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    moneyColumn<Line>({
      id: 'price',
      header: m.inv_bill_col_price(),
      amount: (l) => l.unitPrice,
      currency: () => p!.currency,
      def: { enableSorting: false },
    }),
    moneyColumn<Line>({
      id: 'taxable',
      header: m.inv_bill_taxable(),
      amount: (l) => l.taxableValue,
      currency: () => p!.currency,
      sub: (l) => m.inv_u4_bill_gst_rate({ rate: trimQty(l.gstRate) }),
      def: { enableSorting: false },
    }),
    moneyColumn<Line>({
      id: 'stock',
      header: m.inv_ret_stock_value(),
      amount: (l) => l.stockValue,
      currency: () => p!.currency,
      def: { enableSorting: false },
    }),
  ];
  const model = createDataTable<Line>({
    get data() {
      return r?.lines ?? [];
    },
    columns,
    getRowId: (l, i) => l.id ?? String(i),
  });
</script>

<svelte:head
  ><title
    >{r?.debitNoteNumber ?? m.inv_tab_returns()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseReturns}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_returns()} back={{ href: backHref, label: m.inv_tab_returns() }} />
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_ret_forbidden_title()}
      forbiddenBody={m.inv_ret_forbidden({ business: p.businessName })}
    />
  </div>
{:else if section.status === 'error'}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_returns()} back={{ href: backHref, label: m.inv_tab_returns() }} />
    <PageEmpty
      kind="restricted"
      title={m.inv_u4_ret_load_error()}
      description={section.error.message}
      action={{ label: m.common_retry(), onclick: () => ret.refetch() }}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader
      title={r?.debitNoteNumber ?? m.inv_tab_returns()}
      back={{ href: backHref, label: m.inv_tab_returns() }}
    >
      {#snippet status()}
        {#if r}<StatusBadge tone="neutral" label={returnKindLabel(r.kind)} />{/if}
      {/snippet}
      {#snippet meta()}
        {#if r}
          {m.inv_ret_detail_lead({
            supplier: r.supplier.name,
            date: formatDateKey(r.debitNoteDate),
            reason: returnReasonLabel(r.reasonCode),
            by: r.createdBy,
          })}
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if r}
          <Button variant="outline" loading={pdfBusy} onclick={() => downloadPdf(r)}
            >{#if !pdfBusy}<Icon name="download" size={16} />{/if}{m.inv_ret_pdf()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if r?.bill}
      <p class="-mt-4 text-sm text-muted-foreground tabular-nums">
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
    {#if pdfError}<Alert tone="destructive">{pdfError}</Alert>{/if}

    <FactList label={m.inv_u4_ret_facts()} facts={r ? facts(r) : []} loading={!r} />
    {#if r?.note}<p class="-mt-4 text-sm text-muted-foreground">{r.note}</p>{/if}

    <Section title={m.inv_ret_lines()} count={r?.lines.length}>
      {#if !r}
        <TableSkeleton
          columns={[{ label: m.inv_grn_col_item() }, { numeric: true }, { numeric: true }]}
          rows={3}
        />
      {:else}
        <DataTable {model} label={m.inv_ret_lines()} stickyFirstColumn />
      {/if}
    </Section>
  </div>
{/if}
