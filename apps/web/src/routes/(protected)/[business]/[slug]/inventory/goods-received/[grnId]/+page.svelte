<script lang="ts">
  import {
    fetchGoodsReceipt,
    formatDateKey,
    formatDateTime,
    purchasingKeys,
    toSectionState,
    unitLabel,
    type GoodsReceipt,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    FactList,
    Icon,
    PageEmpty,
    PageHeader,
    RowActions,
    Section,
    StatusBadge,
    TableSkeleton,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    type ColumnDef,
    type Fact,
    type RowAction,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import ReceivedTagsButton from '$lib/labels/ReceivedTagsButton.svelte';
  import { trimQty, verdictLabel } from '$lib/inventory/purchasing';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One goods receipt (RX-04; UI-4c Detail): who received what from whom,
   * the supplier's invoice, whether it is billed yet (the one primary
   * action is entering the bill while something is still to bill), and
   * (cost roles) each line's price, its share of the charges and the
   * landed cost stock is valued at. Print labels is the secondary action;
   * Return goods sits in the overflow menu. Damaged and charges columns
   * show only when some line has them.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const grnId = $derived(page.params.grnId ?? '');

  const receipt = createQuery(() => ({
    queryKey: purchasingKeys.receipt(p?.businessId ?? '', grnId),
    queryFn: () => fetchGoodsReceipt(client, p!.businessId, grnId),
    enabled: !!p && !!access?.goodsReceipts && !!grnId,
  }));
  const section = $derived(toSectionState(receipt, { isEmpty: () => false }));
  const r = $derived(receipt.data);
  const cur = $derived(p?.currency ?? 'INR');
  const short = (v: string | null | undefined) => (v ? (moneyText(v, cur)?.short ?? '') : '');
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const backHref = $derived(p ? `${p.tenant}/inventory/goods-received` : '');
  const billHref = (g: GoodsReceipt) =>
    `${p!.tenant}/inventory/bills/new?supplier=${g.supplier!.id}&grn=${g.id}`;

  function facts(g: GoodsReceipt): Fact[] {
    const out: Fact[] = [
      {
        id: 'invoice',
        label: m.inv_grn_invoice_no(),
        value: g.supplierInvoiceNo ?? '—',
        sub: g.supplierInvoiceDate ? formatDateKey(g.supplierInvoiceDate) : null,
      },
      {
        id: 'billing',
        label: m.inv_u4_grn_col_billing(),
        value:
          g.billing === 'billed'
            ? m.inv_u4_grn_billed()
            : g.billing === 'part'
              ? m.inv_u4_grn_part_billed()
              : m.inv_u4_grn_not_billed(),
        sub:
          g.unbilledValue && g.billing !== 'billed'
            ? m.inv_u4_grn_to_bill({ amount: short(g.unbilledValue) })
            : null,
        tone: g.billing === 'billed' ? 'default' : 'warning',
      },
    ];
    if (access?.seeCost) {
      const charges = Number(g.freightAmount ?? 0) + Number(g.otherCharges ?? 0);
      out.push({
        id: 'landed',
        label: m.inv_grn_col_landed_value(),
        value: short(g.landedValue) || '—',
        exact: g.landedValue ? moneyText(g.landedValue, cur)?.exact : undefined,
        sub:
          charges > 0
            ? m.inv_u4_grn_charges_sub({
                charges: short(String(charges)),
                basis: g.landedBasis === 'qty' ? m.inv_grn_by_qty() : m.inv_grn_by_value(),
              })
            : null,
      });
    }
    return out;
  }
  const overflow = (g: GoodsReceipt): RowAction[] =>
    access?.enterReturn && g.supplier
      ? [
          {
            label: m.inv_ret_this_grn(),
            icon: 'undo',
            href: `${p!.tenant}/inventory/purchase-returns/new?grn=${g.id}`,
          },
        ]
      : [];

  type Line = GoodsReceipt['lines'][number];
  const lines = $derived(r?.lines ?? []);
  const anyDamaged = $derived(lines.some((l) => Number(l.damagedQty) > 0));
  const anyCharges = $derived(lines.some((l) => Number(l.landedCost ?? 0) > 0));
  const columns = $derived<ColumnDef<Line>[]>([
    textColumn<Line>({
      id: 'item',
      header: m.inv_grn_col_item(),
      primary: true,
      value: (l) => l.description ?? l.name,
      tag: (l) => (r?.kind === 'po' && l.verdict !== 'within' ? verdictLabel(l.verdict) : null),
      sub: (l) => (l.reasonCode || l.note ? (l.note ?? null) : null),
      def: { size: 300, enableSorting: false },
    }),
    textColumn<Line>({
      id: 'qty',
      header: m.inv_grn_col_qty(),
      value: (l) => `${trimQty(l.qty)} ${unitLabel(l.unit)}`,
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    textColumn<Line>({
      id: 'damaged',
      header: m.inv_grn_col_damaged(),
      value: (l) =>
        Number(l.damagedQty) > 0 ? `${trimQty(l.damagedQty)} ${unitLabel(l.unit)}` : null,
      def: { enableSorting: false, meta: { numeric: true } },
    }),
    ...(access?.seeCost
      ? [
          moneyColumn<Line>({
            id: 'price',
            header: m.inv_grn_col_price(),
            amount: (l) => l.unitCost,
            currency: () => cur,
            def: { enableSorting: false },
          }),
          moneyColumn<Line>({
            id: 'charges',
            header: m.inv_grn_col_charges(),
            amount: (l) => l.landedCost,
            currency: () => cur,
            def: { enableSorting: false },
          }),
          moneyColumn<Line>({
            id: 'landed',
            header: m.inv_grn_col_landed(),
            amount: (l) => l.landedUnitCost,
            currency: () => cur,
            def: { enableSorting: false },
          }),
        ]
      : []),
  ]);
  const model = createDataTable<Line>({
    get data() {
      return lines;
    },
    get columns() {
      return columns;
    },
    getRowId: (l) => l.id,
    state: {
      get columnVisibility() {
        return { damaged: anyDamaged, charges: anyCharges };
      },
    },
  });
</script>

<svelte:head
  ><title
    >{r?.grnNumber ?? m.inv_tab_goods_received()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.goodsReceipts}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_tab_goods_received()}
      back={{ href: backHref, label: m.inv_tab_goods_received() }}
    />
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_grn_forbidden_title()}
      forbiddenBody={m.inv_po_forbidden_body({ business: p.businessName })}
    />
  </div>
{:else if section.status === 'error'}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_tab_goods_received()}
      back={{ href: backHref, label: m.inv_tab_goods_received() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.inv_u4_grn_load_error()}
      description={section.error.message}
      action={{ label: m.common_retry(), onclick: () => receipt.refetch() }}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader
      title={r?.grnNumber ?? m.inv_tab_goods_received()}
      back={{ href: backHref, label: m.inv_tab_goods_received() }}
    >
      {#snippet status()}
        {#if r?.kind === 'direct'}<StatusBadge tone="neutral" label={m.inv_grn_direct()} />{/if}
      {/snippet}
      {#snippet meta()}
        {#if r}
          {m.inv_grn_detail_lead({
            supplier: r.supplier?.name ?? m.inv_no_supplier(),
            when: when(r.receivedAt),
            by: r.receivedBy,
          })}
        {/if}
      {/snippet}
      {#snippet actions()}
        {#if r}
          {#if overflow(r).length}<RowActions actions={overflow(r)} label={r.grnNumber} />{/if}
          <!-- RX-14: tags for what arrived undamaged. -->
          <ReceivedTagsButton
            businessId={p.businessId}
            timezone={p.timezone}
            subject={r.grnNumber}
            lines={r.lines.map((l) => ({
              catalogItemId: l.catalogItemId,
              variantId: l.variantId,
              qty: Number(l.qty) - Number(l.damagedQty),
            }))}
          />
          {#if access.enterBill && r.supplier && r.billing !== 'billed'}
            <Button href={billHref(r)}
              ><Icon name="receipts" size={16} />{m.inv_bill_this_grn()}</Button
            >
          {/if}
        {/if}
      {/snippet}
    </PageHeader>

    {#if r?.purchaseOrderId && r.orderNumber}
      <Button
        variant="link"
        class="-mt-4 h-auto min-h-11 self-start p-0 tabular-nums"
        href={`${p.tenant}/inventory/purchase-orders/${r.purchaseOrderId}`}
        >{m.inv_grn_against_po({ number: r.orderNumber })}</Button
      >
    {/if}

    <FactList label={m.inv_u4_grn_facts()} facts={r ? facts(r) : []} loading={!r} />

    {#if r?.costOverride}
      <p class="text-sm text-warning-ink">
        {m.inv_grn_override_recorded({ note: r.costOverride.note ?? '' })}
      </p>
    {/if}
    {#if r?.note}<p class="text-sm text-muted-foreground">{r.note}</p>{/if}

    <Section title={m.inv_grn_lines()} count={r?.lines.length}>
      {#if !r}
        <TableSkeleton
          columns={[{ label: m.inv_grn_col_item() }, { numeric: true }, { numeric: true }]}
          rows={4}
        />
      {:else}
        <DataTable {model} label={m.inv_grn_lines()} stickyFirstColumn />
      {/if}
    </Section>
  </div>
{/if}
