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

type Axis = CatalogItem['variantAxes'][number];
const valueOf = (v: CatalogVariant, key: string) => v.values[key] ?? '';

/** The axes to lay out: the item's, else the first value key of its first variant. */
function axesOf(item: Pick<CatalogItem, 'variants' | 'variantAxes'>): readonly Axis[] {
  if (item.variantAxes.length) return item.variantAxes;
  return [{ key: Object.keys(item.variants[0]?.values ?? {})[0] ?? 'variant', label: '' }];
}

/** The across axis' values in first-seen order; one '' column for a one-axis product. */
function columnsOf(variants: readonly CatalogVariant[], across: Axis | null): string[] {
  if (!across) return [''];
  return [...new Set(variants.map((v) => valueOf(v, across.key)))];
}

function cellOf(
  v: CatalogVariant,
  down: readonly Axis[],
  across: Axis | null,
  base: number,
): GridCell {
  const values = [
    ...(across ? [valueOf(v, across.key)] : []),
    ...down.map((a) => valueOf(v, a.key)),
  ];
  return {
    variant: v,
    label: values.filter(Boolean).join(', '),
    priceDiffers: v.price !== null && Number(v.price) !== base,
  };
}

/** The highest variant price above the product's own, else null. */
function highestExtraOf(variants: readonly CatalogVariant[], base: number): number | null {
  const above = variants
    .map((v) => (v.price === null ? base : Number(v.price)))
    .filter((p) => p > base);
  return above.length ? Math.max(...above) : null;
}

export function variantGrid(
  item: Pick<CatalogItem, 'price' | 'variants' | 'variantAxes'>,
): VariantGrid {
  const variants = [...item.variants].sort((a, b) => a.sortOrder - b.sortOrder);
  const axes = axesOf(item);
  const across = axes.length > 1 ? axes[axes.length - 1]! : null;
  const down = across ? axes.slice(0, -1) : axes;
  const columns = columnsOf(variants, across);
  const base = Number(item.price);
  const byRow = new Map<string, GridRow>();
  for (const v of variants) {
    const key = JSON.stringify(down.map((a) => valueOf(v, a.key)));
    const row = byRow.get(key) ?? {
      key,
      label: down.map((a) => valueOf(v, a.key)).join(' / '),
      cells: columns.map(() => null),
    };
    byRow.set(key, row);
    row.cells[across ? columns.indexOf(valueOf(v, across.key)) : 0] = cellOf(v, down, across, base);
  }
  const counts = axes.map((a) => {
    const size = new Set(variants.map((v) => valueOf(v, a.key)).filter(Boolean)).size;
    return a.label ? `${a.label} ${size}` : String(size);
  });
  return {
    rowHeader:
      down
        .map((a) => a.label)
        .filter(Boolean)
        .join(' / ') || '—',
    columns,
    rows: [...byRow.values()],
    axisSummary: counts.join(' × '),
    highestExtra: highestExtraOf(variants, base),
  };
}
