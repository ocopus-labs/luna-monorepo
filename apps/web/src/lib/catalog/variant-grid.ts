import type { CatalogItem, CatalogVariant } from '@ocopus/client-core';

/**
 * The product page's size × colour grid (UI-4b): the last axis across
 * (colours), the other axes down (sizes, or size / fit), in the variants'
 * own order. A combination the product doesn't come in is a `null` cell
 * (drawn hatched). A one-axis product (sizes only) goes down, one column.
 */
export interface GridCell {
  variant: CatalogVariant;
  /** "Teal, M": every axis value, the column's last. */
  label: string;
  /** Its price differs from the product's own. */
  priceDiffers: boolean;
}

export interface GridRow {
  key: string;
  label: string;
  cells: Array<GridCell | null>;
}

export interface VariantGrid {
  /** The down axis' label ("Size"), or "Size / Fit". */
  rowHeader: string;
  /** The across axis' values ("Teal", "Maroon"); one '' column for a one-axis product. */
  columns: string[];
  rows: GridRow[];
  /** "Size 5 × Colour 4": how many values each axis has. */
  axisSummary: string;
  /** The highest variant price above the product's own, else null. */
  highestExtra: number | null;
}

export function variantGrid(
  item: Pick<CatalogItem, 'price' | 'variants' | 'variantAxes'>,
): VariantGrid {
  const variants = [...item.variants].sort((a, b) => a.sortOrder - b.sortOrder);
  const axes = item.variantAxes.length
    ? item.variantAxes
    : [{ key: Object.keys(variants[0]?.values ?? {})[0] ?? 'variant', label: '' }];
  const across = axes.length > 1 ? axes[axes.length - 1]! : null;
  const down = across ? axes.slice(0, -1) : axes;
  const valueOf = (v: CatalogVariant, key: string) => v.values[key] ?? '';
  const rowKey = (v: CatalogVariant) => JSON.stringify(down.map((a) => valueOf(v, a.key)));
  const columns: string[] = across ? [] : [''];
  const rows: GridRow[] = [];
  const byRow = new Map<string, GridRow>();
  if (across) {
    for (const v of variants) {
      const c = valueOf(v, across.key);
      if (!columns.includes(c)) columns.push(c);
    }
  }
  const base = Number(item.price);
  let highestExtra: number | null = null;
  for (const v of variants) {
    const key = rowKey(v);
    let row = byRow.get(key);
    if (!row) {
      row = {
        key,
        label: down.map((a) => valueOf(v, a.key)).join(' / '),
        cells: columns.map(() => null),
      };
      byRow.set(key, row);
      rows.push(row);
    }
    const price = v.price === null ? base : Number(v.price);
    if (price > base) highestExtra = Math.max(highestExtra ?? 0, price);
    const col = across ? columns.indexOf(valueOf(v, across.key)) : 0;
    row.cells[col] = {
      variant: v,
      label: [...(across ? [valueOf(v, across.key)] : []), ...down.map((a) => valueOf(v, a.key))]
        .filter(Boolean)
        .join(', '),
      priceDiffers: v.price !== null && Number(v.price) !== base,
    };
  }
  const counts = axes.map((a) => {
    const values = new Set(variants.map((v) => valueOf(v, a.key)).filter(Boolean));
    return a.label ? `${a.label} ${values.size}` : String(values.size);
  });
  return {
    rowHeader:
      down
        .map((a) => a.label)
        .filter(Boolean)
        .join(' / ') || '—',
    columns,
    rows,
    axisSummary: counts.join(' × '),
    highestExtra,
  };
}
