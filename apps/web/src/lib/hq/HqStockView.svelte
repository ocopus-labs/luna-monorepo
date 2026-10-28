<script lang="ts">
  import type { HqStock, HqStockCell, HqStockOutlet, HqStockRow } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    Cell,
    DataTable,
    createDataTable,
    renderSnippet,
    type ColumnDef,
    type DataTableModel,
  } from '@ocopus/ui';
  import { hasQuantity, quantity } from './format';
  import { shortOutletName } from './page';

  /**
   * HQ stock matrix (RX-37 `hq/stock`; UI-4a): style (or SKU) × outlet, on
   * hand now with what is on its way beside it, warehouses marked. It is the
   * one table that truly overflows (an outlet per column), so only the table
   * scrolls and the item column stays pinned (archetypes §4). Sizes and
   * colours, when asked for, are the style's sub-rows. Quantities are base
   * units; the API sums across outlets only when units agree.
   */
  interface MatrixRow {
    key: string;
    name: string;
    code: string | null;
    total: string | null;
    totalInTransit: string | null;
    cells: readonly HqStockCell[];
    subRows?: MatrixRow[];
  }

  interface Props {
    data: HqStock;
    rows: readonly HqStockRow[];
    brandName: string;
  }

  let { data, rows, brandName }: Props = $props();

  const matrix = $derived<MatrixRow[]>(
    rows.map((r) => ({
      key: r.key,
      name: r.name,
      code: r.styleCode ?? r.sku ?? null,
      total: r.onHand,
      totalInTransit: r.inTransit,
      cells: r.cells,
      subRows: r.variants?.length
        ? r.variants.map((v) => ({
            key: `${r.key}:${v.variantId}`,
            name: v.label,
            code: v.sku ?? null,
            total: null,
            totalInTransit: null,
            cells: v.cells,
          }))
        : undefined,
    })),
  );

  const cellOf = (r: MatrixRow, o: HqStockOutlet) =>
    r.cells.find((c) => c.businessId === o.businessId) ?? null;

  function columns(outlets: readonly HqStockOutlet[], by: HqStock['by']): ColumnDef<MatrixRow>[] {
    const head = by === 'sku' ? m.hq_col_sku() : m.hq_col_style();
    return [
      {
        id: 'item',
        accessorKey: 'name',
        header: head,
        meta: { primary: true, label: head },
        cell: ({ row }) => renderSnippet(itemCell, row.original),
        aggregatedCell: ({ row }) => renderSnippet(itemCell, row.original),
      },
      {
        id: 'total',
        accessorFn: (r) => Number(r.total ?? 0),
        header: m.hq_col_total(),
        meta: { numeric: true, label: m.hq_col_total() },
        cell: ({ row }) => renderSnippet(totalCell, row.original),
        aggregatedCell: ({ row }) => renderSnippet(totalCell, row.original),
      },
      ...outlets.map(
        (o): ColumnDef<MatrixRow> => ({
          id: `o:${o.businessId}`,
          accessorFn: (r) => Number(cellOf(r, o)?.onHand ?? 0),
          header: () => renderSnippet(outletHead, o),
          meta: { numeric: true, label: o.name },
          cell: ({ row }) => renderSnippet(qtyCell, cellOf(row.original, o)),
          aggregatedCell: ({ row }) => renderSnippet(qtyCell, cellOf(row.original, o)),
        }),
      ),
    ];
  }

  // Made once per set of outlet columns (they don't change between pages).
  let made: { key: string; model: DataTableModel<MatrixRow> } | null = null;
  function modelFor(d: HqStock): DataTableModel<MatrixRow> {
    const key = `${d.by}|${d.outlets.map((o) => o.businessId).join(',')}`;
    if (made?.key !== key) {
      made = {
        key,
        model: createDataTable<MatrixRow>({
          get data() {
            return matrix;
          },
          columns: columns(d.outlets, d.by),
          getRowId: (r) => r.key,
          getSubRows: (r) => r.subRows,
          features: { sorting: true, expanding: true },
          initialState: { expanded: true },
        }),
      };
    }
    return made.model;
  }
  const model = $derived(modelFor(data));
</script>

{#snippet itemCell(r: MatrixRow)}
  <Cell strong={r.total !== null} value={r.name} sub={r.code} />
{/snippet}

{#snippet totalCell(r: MatrixRow)}
  <Cell
    numeric
    value={r.total === null ? '—' : quantity(r.total)}
    quiet={r.total === null}
    strong
    sub={hasQuantity(r.totalInTransit)
      ? m.hq_stock_in_transit_short({ qty: quantity(r.totalInTransit) })
      : null}
  />
{/snippet}

{#snippet qtyCell(c: HqStockCell | null)}
  {#if c && (hasQuantity(c.onHand) || hasQuantity(c.inTransit))}
    <Cell
      numeric
      value={quantity(c.onHand)}
      tone={Number(c.onHand) < 0 ? 'destructive' : 'default'}
      sub={hasQuantity(c.inTransit)
        ? m.hq_stock_in_transit_short({ qty: quantity(c.inTransit) })
        : null}
    />
  {:else}
    <Cell numeric value="—" quiet />
  {/if}
{/snippet}

{#snippet outletHead(o: HqStockOutlet)}
  <span class="inline-flex flex-col items-end leading-4">
    <span class="whitespace-nowrap">{shortOutletName(o.name, brandName)}</span>
    {#if o.kind === 'warehouse'}<span class="text-xs font-normal text-muted-foreground"
        >{m.hq_kind_warehouse()}</span
      >{/if}
  </span>
{/snippet}

<div data-testid="hq-stock-items">
  <DataTable {model} label={m.hq_stock_matrix_title()} stickyFirstColumn />
</div>
