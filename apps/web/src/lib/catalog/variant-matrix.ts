import type { CatalogItem, CatalogVariantAxis } from '@ocopus/client-core';

/**
 * RX-13: the pure parts of the variant matrix editor and generator. The
 * server is the authority (SKU rules, code uniqueness, price ≤ MRP); these
 * only shape the screen and catch the obvious before a round trip.
 */

/** An axis key from its label (`Fit type` → `fit_type`); the API's key rule. */
export function axisKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'a_$1')
    .slice(0, 32);
}

/** Comma-separated values, trimmed, blanks and case-insensitive repeats dropped. */
export function splitValues(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(',')) {
    const v = raw.trim();
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
  }
  return out;
}

interface ReadyAxis {
  readonly key: string;
  readonly values: readonly string[];
}

const comboKey = (keys: readonly string[], values: Readonly<Record<string, string>>) =>
  JSON.stringify(keys.map((k) => (values[k] ?? '').trim().toLowerCase()));

/** Combinations of `axes` the item doesn't have yet. */
export function comboCount(
  axes: readonly ReadyAxis[],
  item: Pick<CatalogItem, 'variants'>,
): number {
  if (!axes.length) return 0;
  const keys = axes.map((a) => a.key);
  let combos: Record<string, string>[] = [{}];
  for (const a of axes) combos = combos.flatMap((c) => a.values.map((v) => ({ ...c, [a.key]: v })));
  const have = new Set(item.variants.map((v) => comboKey(keys, v.values)));
  return combos.filter((c) => !have.has(comboKey(keys, c))).length;
}

/** The API's SKU token rule: upper case, A–Z 0–9 only. */
export function skuToken(value: string): string {
  return value
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * QA CAT-1/ONB-2: a style code from the item's name when none was typed, so
 * the default SKU pattern (`{style}-{colour}-{size}`) works for a new
 * product made with its sizes and colours ("Linen Shirt" → `LINENSHIRT`).
 * Empty when the name has no Latin letters or digits.
 */
export function styleFromName(name: string): string {
  return skuToken(name).slice(0, 12);
}

/** The first SKU the pattern would make (a preview; `null` when it can't). */
export function previewSku(
  pattern: string,
  style: string,
  axes: readonly ReadyAxis[],
): string | null {
  if (!pattern.trim() || !axes.length) return null;
  let ok = true;
  const sku = pattern.replace(/\{([a-z][a-z0-9_]{0,31})\}/g, (_, key: string) => {
    if (key === 'style') {
      if (!style.trim()) ok = false;
      return skuToken(style);
    }
    const axis = axes.find((a) => a.key === key);
    if (!axis) ok = false;
    return skuToken(axis?.values[0] ?? '');
  });
  return ok && !/[{}]/.test(sku) ? sku.trim() : null;
}

/** CQ-29: why a SKU the pattern would make can't be saved. */
export type SkuClash =
  | {
      readonly kind: 'twins';
      readonly sku: string;
      readonly first: string;
      readonly second: string;
    }
  | { readonly kind: 'taken'; readonly sku: string; readonly item: string };

const SKU_TOKEN = /\{([a-z][a-z0-9_]{0,31})\}/g;

/**
 * CQ-29: the SKUs the pattern would give the combinations the item lacks,
 * checked before a round trip: two combinations with one SKU (an axis left
 * out of the pattern) and SKUs already in `taken` (code → product). Empty
 * when the pattern can't render (an unknown token, no style code): the
 * server says why. A preview only; the server checks the whole catalog.
 */
export function skuClashes(
  pattern: string,
  style: string,
  axes: readonly ReadyAxis[],
  item: Pick<CatalogItem, 'variants'>,
  taken: ReadonlyMap<string, string> = new Map(),
): SkuClash[] {
  if (!pattern.trim() || !axes.length) return [];
  const keys = axes.map((a) => a.key);
  let combos: Record<string, string>[] = [{}];
  for (const a of axes) combos = combos.flatMap((c) => a.values.map((v) => ({ ...c, [a.key]: v })));
  const have = new Set(item.variants.map((v) => comboKey(keys, v.values)));
  const seen = new Map<string, string>();
  const out: SkuClash[] = [];
  for (const combo of combos.filter((c) => !have.has(comboKey(keys, c)))) {
    let ok = true;
    const sku = pattern
      .replace(SKU_TOKEN, (_, key: string) => {
        if (key === 'style') {
          if (!style.trim()) ok = false;
          return skuToken(style);
        }
        if (combo[key] === undefined) ok = false;
        return skuToken(combo[key] ?? '');
      })
      .trim();
    if (!ok || !sku || /[{}]/.test(sku)) return [];
    const label = keys.map((k) => combo[k]).join(' / ');
    const twin = seen.get(sku);
    if (twin !== undefined) {
      if (!out.some((c) => c.sku === sku))
        out.push({ kind: 'twins', sku, first: twin, second: label });
      continue;
    }
    seen.set(sku, label);
    const holder = taken.get(sku);
    if (holder !== undefined) out.push({ kind: 'taken', sku, item: holder });
  }
  return out;
}

/** CQ-29: every code `items` carry (item and variant barcodes and SKUs) → its product. */
export function codesOf(
  items: readonly Pick<CatalogItem, 'id' | 'name' | 'sku' | 'barcode' | 'variants'>[],
): Map<string, string> {
  const out = new Map<string, string>();
  const put = (code: string | null | undefined, name: string) => {
    if (code && !out.has(code)) out.set(code, name);
  };
  for (const i of items) {
    put(i.sku, i.name);
    put(i.barcode, i.name);
    for (const v of i.variants) {
      put(v.sku, i.name);
      put(v.barcode, i.name);
    }
  }
  return out;
}

/** One editable variant on the grid. Money as decimal strings ('' = the item's). */
export interface MatrixCell {
  key: string;
  id?: string;
  version?: number;
  values: Record<string, string>;
  price: string;
  mrp: string;
  sku: string;
  barcode: string;
  barcodeFormat: string | null;
  isAvailable: boolean;
  sortOrder: number;
}

export function cellsOf(item: Pick<CatalogItem, 'variants'>): MatrixCell[] {
  return [...item.variants]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((v) => ({
      key: v.id,
      id: v.id,
      version: v.version,
      values: { ...v.values },
      price: v.price ?? '',
      mrp: v.mrp ?? '',
      sku: v.sku ?? '',
      barcode: v.barcode ?? '',
      barcodeFormat: v.barcodeFormat,
      isAvailable: v.isAvailable,
      sortOrder: v.sortOrder,
    }));
}

export interface MatrixRow {
  /** Stable key of the row (its values on the row axes). */
  key: string;
  /** `Navy` or `Navy / Slim`; empty for a one-axis item (one row). */
  label: string;
}

export interface MatrixLayout {
  rows: MatrixRow[];
  /** Values of the last axis, in first-seen order. */
  columns: string[];
  rowAxes: CatalogVariantAxis[];
  columnAxis: CatalogVariantAxis | null;
  /** `rowKey` + `\u0000` + column value → index into `cells`. */
  at: Map<string, number>;
}

export const cellAt = (row: string, column: string) => `${row}\u0000${column}`;

/**
 * The grid: the last axis across (sizes), every other axis down (colour,
 * or colour / fit), in the variants' own order.
 */
export function layoutOf(
  axes: readonly CatalogVariantAxis[],
  cells: readonly MatrixCell[],
): MatrixLayout {
  const columnAxis = axes.length ? axes[axes.length - 1]! : null;
  const rowAxes = axes.slice(0, -1);
  const rows: MatrixRow[] = [];
  const columns: string[] = [];
  const at = new Map<string, number>();
  if (!columnAxis) return { rows, columns, rowAxes, columnAxis, at };
  const seenRows = new Set<string>();
  const seenCols = new Set<string>();
  cells.forEach((c, i) => {
    const rowKey = rowKeyOf(rowAxes, c.values);
    if (!seenRows.has(rowKey)) {
      seenRows.add(rowKey);
      rows.push({ key: rowKey, label: rowAxes.map((a) => c.values[a.key] ?? '').join(' / ') });
    }
    const col = c.values[columnAxis.key] ?? '';
    if (!seenCols.has(col.toLowerCase())) {
      seenCols.add(col.toLowerCase());
      columns.push(col);
    }
    at.set(cellAt(rowKey, col.toLowerCase()), i);
  });
  return { rows, columns, rowAxes, columnAxis, at };
}

export function rowKeyOf(
  rowAxes: readonly CatalogVariantAxis[],
  values: Readonly<Record<string, string>>,
) {
  return JSON.stringify(rowAxes.map((a) => (values[a.key] ?? '').toLowerCase()));
}

/** The variant's label as the till shows it (`Navy / M`). */
export function cellLabel(
  axes: readonly CatalogVariantAxis[],
  cell: Pick<MatrixCell, 'values'>,
): string {
  return axes
    .map((a) => cell.values[a.key] ?? '')
    .filter(Boolean)
    .join(' / ');
}

/**
 * Apply a row's bulk price and/or MRP to each of its cells. A blank bulk
 * field leaves the cells' own value alone. Returns the new cells.
 */
export function applyRow(
  cells: readonly MatrixCell[],
  rowAxes: readonly CatalogVariantAxis[],
  rowKey: string,
  bulk: { price: string; mrp: string },
): MatrixCell[] {
  const price = bulk.price.trim();
  const mrp = bulk.mrp.trim();
  return cells.map((c) =>
    rowKeyOf(rowAxes, c.values) !== rowKey
      ? c
      : { ...c, ...(price && { price }), ...(mrp && { mrp }) },
  );
}

/** The first cell whose effective price is above its effective MRP, or null. */
export function firstAboveMrp(
  item: Pick<CatalogItem, 'price' | 'mrp'>,
  cells: readonly MatrixCell[],
): MatrixCell | null {
  for (const c of cells) {
    const price = Number(c.price.trim() || item.price);
    const mrp = Number(c.mrp.trim() || item.mrp || 0);
    if (mrp > 0 && price > mrp) return c;
  }
  return null;
}
