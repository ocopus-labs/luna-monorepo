<script lang="ts">
  import type {
    HqStock,
    HqStockCell,
    HqStockMoney,
    HqStockOutlet,
    HqStockRow,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Badge, Icon, StatStrip, Table, type Stat } from '@ocopus/ui';
  import { count, hasQuantity, money, quantity } from './format';

  /**
   * HQ stock (RX-37 `hq/stock`, retail-erp-plan RX-38): style (or SKU) ×
   * outlet, on hand now with goods on the road beside it, warehouses marked.
   * Stock is a snapshot (HQ sees current stock and its value at weighted
   * average cost, never the movement history). Values are per currency and
   * only for roles that see money; quantities are base units and are summed
   * across outlets by the API only when the units agree.
   */
  interface Props {
    /** The first page's header (outlets, totals) and every row loaded so far. */
    data: HqStock;
    rows: readonly HqStockRow[];
    /** The style × outlet grid (off when there are no rows to show). */
    showItems?: boolean;
  }

  let { data, rows, showItems = true }: Props = $props();

  const outlets = $derived(data.outlets);
  const multi = $derived((data.byCurrency ?? []).length > 1);

  function moneyStats(t: HqStockMoney): Stat[] {
    return [
      {
        id: `value-${t.currency}`,
        label: multi ? m.hq_stock_value_in({ currency: t.currency }) : m.hq_stock_value(),
        value: money(t.value, t.currency),
      },
      {
        id: `transit-${t.currency}`,
        label: multi
          ? m.hq_stock_transit_value_in({ currency: t.currency })
          : m.hq_stock_transit_value(),
        value: money(t.inTransitValue, t.currency),
      },
    ];
  }

  const stats = $derived<Stat[]>([
    { id: 'outlets', label: m.hq_stock_outlets(), value: count(outlets.length) },
    ...(data.money ? (data.byCurrency ?? []).flatMap(moneyStats) : []),
  ]);

  const cellOf = (cells: readonly HqStockCell[], o: HqStockOutlet) =>
    cells.find((c) => c.businessId === o.businessId) ?? null;
  const totalOf = (o: HqStockOutlet) =>
    data.outletTotals?.find((t) => t.businessId === o.businessId) ?? null;
</script>

{#snippet cell(c: HqStockCell | null)}
  {#if c && (hasQuantity(c.onHand) || hasQuantity(c.inTransit))}
    <span class="flex flex-col items-end gap-0.5">
      <span class={Number(c.onHand) < 0 ? 'text-destructive' : 'text-foreground'} data-on-hand
        >{quantity(c.onHand)}</span
      >
      {#if hasQuantity(c.inTransit)}
        <span class="inline-flex items-center gap-1 text-xs text-muted-foreground" data-in-transit>
          <Icon name="transfer" size={16} />{m.hq_stock_in_transit_short({
            qty: quantity(c.inTransit),
          })}
        </span>
      {/if}
    </span>
  {:else}
    <span class="text-muted-foreground">—</span>
  {/if}
{/snippet}

{#snippet outletHead(o: HqStockOutlet)}
  <span class="inline-flex flex-col items-end gap-1">
    <span class="max-w-32 truncate" title={o.name}>{o.name}</span>
    {#if o.kind === 'warehouse'}<Badge tone="info">{m.hq_kind_warehouse()}</Badge>{/if}
  </span>
{/snippet}

<div class="flex flex-col gap-8" data-testid="hq-stock">
  <StatStrip {stats} />

  {#if data.outletTotals}
    <Table.Root label={m.hq_stock_outlets_table()}>
      <Table.Header>
        <Table.Row>
          <Table.Head class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
            >{m.hq_col_outlet()}</Table.Head
          >
          <Table.Head>{m.hq_col_kind()}</Table.Head>
          <Table.Head numeric>{m.hq_col_stock_items()}</Table.Head>
          {#if data.money}
            <Table.Head numeric>{m.hq_col_stock_value()}</Table.Head>
            <Table.Head numeric>{m.hq_col_transit_value()}</Table.Head>
          {/if}
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each outlets as o (o.businessId)}
          {@const t = totalOf(o)}
          <Table.Row>
            <Table.Head
              scope="row"
              class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
            >
              <span class="block max-w-40 truncate font-medium sm:max-w-56" data-outlet-name
                >{o.name}</span
              >
            </Table.Head>
            <Table.Cell>
              {o.kind === 'warehouse' ? m.hq_kind_warehouse() : m.hq_kind_store()}
            </Table.Cell>
            <Table.Cell numeric>{t ? count(t.items) : '—'}</Table.Cell>
            {#if data.money}
              <Table.Cell numeric data-stock-value
                >{money(t?.value, t?.currency ?? o.currency)}</Table.Cell
              >
              <Table.Cell numeric>{money(t?.inTransitValue, t?.currency ?? o.currency)}</Table.Cell>
            {/if}
          </Table.Row>
        {/each}
      </Table.Body>
    </Table.Root>
  {/if}

  {#if showItems}
    <Table.Root label={m.hq_stock_items_table()}>
      <Table.Header>
        <Table.Row>
          <Table.Head
            class="sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]"
          >
            {data.by === 'sku' ? m.hq_col_sku() : m.hq_col_style()}
          </Table.Head>
          <Table.Head numeric>{m.hq_col_total()}</Table.Head>
          {#each outlets as o (o.businessId)}
            <Table.Head numeric>{@render outletHead(o)}</Table.Head>
          {/each}
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {#each rows as row (row.key)}
          <Table.Row>
            <Table.Head
              scope="row"
              class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)]"
            >
              <span class="flex max-w-40 min-w-0 flex-col sm:max-w-64">
                <span class="truncate font-medium text-foreground" data-row-name>{row.name}</span>
                {#if row.sku || row.styleCode}
                  <span class="truncate text-xs text-muted-foreground"
                    >{row.styleCode ?? row.sku}</span
                  >
                {/if}
              </span>
            </Table.Head>
            <Table.Cell numeric>
              <span class="flex flex-col items-end gap-0.5">
                <span class="font-medium">{quantity(row.onHand)}</span>
                {#if hasQuantity(row.inTransit)}
                  <span class="text-xs text-muted-foreground"
                    >{m.hq_stock_in_transit_short({ qty: quantity(row.inTransit) })}</span
                  >
                {/if}
              </span>
            </Table.Cell>
            {#each outlets as o (o.businessId)}
              <Table.Cell numeric>{@render cell(cellOf(row.cells, o))}</Table.Cell>
            {/each}
          </Table.Row>
          {#each row.variants ?? [] as v (v.variantId)}
            <Table.Row>
              <Table.Head
                scope="row"
                class="sticky left-0 z-10 h-14 bg-background text-sm font-normal whitespace-normal text-foreground shadow-[inset_-1px_0_0_var(--border)] first:pl-4"
              >
                <span class="flex max-w-40 min-w-0 flex-col sm:max-w-64">
                  <span class="truncate text-foreground"
                    ><span class="sr-only">{row.name}, </span>{v.label}</span
                  >
                  {#if v.sku}<span class="truncate text-xs text-muted-foreground">{v.sku}</span
                    >{/if}
                </span>
              </Table.Head>
              <Table.Cell numeric><span class="text-muted-foreground">—</span></Table.Cell>
              {#each outlets as o (o.businessId)}
                <Table.Cell numeric>{@render cell(cellOf(v.cells, o))}</Table.Cell>
              {/each}
            </Table.Row>
          {/each}
        {/each}
      </Table.Body>
    </Table.Root>
  {/if}
</div>
