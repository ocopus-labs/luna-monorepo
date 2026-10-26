<script lang="ts">
  import {
    fetchGoodsReceipt,
    formatDateKey,
    formatDateTime,
    formatMoney,
    purchasingKeys,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, Icon, Skeleton, Table } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import ReceivedTagsButton from '$lib/labels/ReceivedTagsButton.svelte';
  import { trimQty, verdictLabel, VERDICT_TONE } from '$lib/inventory/purchasing';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * One goods receipt (RX-04): who received what from whom, the supplier's
   * invoice, and (cost roles) each line's price, its share of the freight
   * and other charges and the landed cost stock is valued at, the damaged
   * quantity, and an owner's acceptance of a price above the order.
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
  const money = (v: string | null | undefined) => (v ? formatMoney(v, p!.currency) : '—');
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
</script>

<svelte:head
  ><title
    >{receipt.data?.grnNumber ?? m.inv_tab_goods_received()} · {m.inv_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.goodsReceipts}
  <StateNotice
    icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
    title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
    body={access.reason === 'feature_disabled'
      ? m.inv_po_off_body()
      : m.inv_po_forbidden_body({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <Button
      variant="ghost"
      size="sm"
      href={`${p.tenant}/inventory/goods-received`}
      class="-mb-4 -ml-3 self-start text-muted-foreground"
      ><Icon name="arrow-left" size={16} />{m.inv_tab_goods_received()}</Button
    >
    <SectionView
      state={section}
      noun={m.inv_grn_noun_one()}
      featureLabel={m.inv_title()}
      onRetry={() => receipt.refetch()}
      retrying={receipt.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <div class="flex flex-col gap-2">
            <Skeleton class="h-9 w-40" /><Skeleton class="h-4 w-72" />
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
          <header class="flex flex-col gap-1.5">
            <div class="flex flex-wrap items-center gap-3">
              <h1
                class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground tabular-nums"
              >
                {r.grnNumber}
              </h1>
              {#if r.kind === 'direct'}<Badge tone="neutral">{m.inv_grn_direct()}</Badge>{/if}
            </div>
            <p class="text-sm text-muted-foreground">
              {m.inv_grn_detail_lead({
                supplier: r.supplier?.name ?? m.inv_no_supplier(),
                when: when(r.receivedAt),
                by: r.receivedBy,
              })}
            </p>
            {#if r.purchaseOrderId && r.orderNumber}
              <Button
                variant="link"
                class="h-auto min-h-11 self-start p-0 tabular-nums"
                href={`${p.tenant}/inventory/purchase-orders/${r.purchaseOrderId}`}
                >{m.inv_grn_against_po({ number: r.orderNumber })}</Button
              >
            {/if}
            <!-- RX-14: tags for what arrived undamaged. -->
            <div class="mt-2">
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
            </div>
            {#if access.enterBill && r.supplier}
              <Button
                variant="outline"
                size="touch"
                class="mt-2 self-start"
                href={`${p.tenant}/inventory/bills/new?supplier=${r.supplier.id}&grn=${r.id}`}
                ><Icon name="receipts" size={16} />{m.inv_bill_this_grn()}</Button
              >
            {/if}
            {#if access.enterReturn && r.supplier}
              <Button
                variant="outline"
                size="touch"
                class="mt-2 self-start"
                href={`${p.tenant}/inventory/purchase-returns/new?grn=${r.id}`}
                ><Icon name="undo" size={16} />{m.inv_ret_this_grn()}</Button
              >
            {/if}
          </header>

          <dl class="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_grn_invoice_no()}</dt>
              <dd class="text-foreground tabular-nums">{r.supplierInvoiceNo ?? '—'}</dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-muted-foreground">{m.inv_grn_invoice_date()}</dt>
              <dd class="text-foreground tabular-nums">
                {r.supplierInvoiceDate ? formatDateKey(r.supplierInvoiceDate) : '—'}
              </dd>
            </div>
            {#if access.seeCost}
              <div class="flex flex-col gap-1">
                <dt class="text-muted-foreground">
                  {m.inv_grn_charges()} · {r.landedBasis === 'qty'
                    ? m.inv_grn_by_qty()
                    : m.inv_grn_by_value()}
                </dt>
                <dd class="text-foreground tabular-nums">
                  {m.inv_grn_charges_split({
                    freight: money(r.freightAmount),
                    other: money(r.otherCharges),
                  })}
                </dd>
              </div>
              <div class="flex flex-col gap-1">
                <dt class="text-muted-foreground">{m.inv_grn_col_landed_value()}</dt>
                <dd class="font-medium text-foreground tabular-nums">{money(r.landedValue)}</dd>
              </div>
            {/if}
          </dl>

          {#if r.costOverride}
            <p class="text-sm text-warning-soft-foreground">
              {m.inv_grn_override_recorded({ note: r.costOverride.note ?? '' })}
            </p>
          {/if}
          {#if r.note}<p class="text-sm text-muted-foreground">{r.note}</p>{/if}

          <section aria-labelledby="grn-lines" class="flex flex-col gap-3">
            <h2 id="grn-lines" class="text-base font-semibold text-foreground">
              {m.inv_grn_lines()}
            </h2>
            <Table.Root caption={m.inv_grn_lines()}>
              <Table.Header>
                <Table.Row>
                  <Table.Head>{m.inv_grn_col_item()}</Table.Head>
                  <Table.Head numeric>{m.inv_grn_col_qty()}</Table.Head>
                  <Table.Head numeric class="max-sm:hidden">{m.inv_grn_col_damaged()}</Table.Head>
                  {#if access.seeCost}
                    <Table.Head numeric class="max-sm:hidden">{m.inv_grn_col_price()}</Table.Head>
                    <Table.Head numeric class="max-md:hidden">{m.inv_grn_col_charges()}</Table.Head>
                    <Table.Head numeric>{m.inv_grn_col_landed()}</Table.Head>
                  {/if}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each r.lines as l (l.id)}
                  <Table.Row>
                    <Table.Cell>
                      <span class="flex flex-col items-start gap-1">
                        <span>{l.description ?? l.name}</span>
                        {#if r.kind === 'po'}
                          <Badge tone={VERDICT_TONE[l.verdict]}>{verdictLabel(l.verdict)}</Badge>
                        {/if}
                      </span>
                    </Table.Cell>
                    <Table.Cell numeric>{trimQty(l.qty)} {l.unit}</Table.Cell>
                    <Table.Cell numeric class="text-muted-foreground max-sm:hidden"
                      >{Number(l.damagedQty) > 0 ? trimQty(l.damagedQty) : '—'}</Table.Cell
                    >
                    {#if access.seeCost}
                      <Table.Cell numeric class="max-sm:hidden">{money(l.unitCost)}</Table.Cell>
                      <Table.Cell numeric class="text-muted-foreground max-md:hidden"
                        >{money(l.landedCost)}</Table.Cell
                      >
                      <Table.Cell numeric class="font-medium">{money(l.landedUnitCost)}</Table.Cell>
                    {/if}
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </section>
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}
