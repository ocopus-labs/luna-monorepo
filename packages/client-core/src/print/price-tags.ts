import { labelSizeMeasure, type LabelSettings } from '@ocopus/domain/browser';
import type { LunaLocale } from '@ocopus/i18n';
import { labelBarcodeFor, type LabelContent } from '@ocopus/print';
import type { CatalogItem, CatalogVariant } from '../catalog/model';
import { translatedName } from './labels';

/**
 * RX-14: what goes on a price tag, from the catalog and the business's label
 * settings (retail-plan §2.5). One `PriceTagRow` per SKU to tag, each with a
 * quantity; `priceTagContent` words it for the label layout.
 *
 * The statutory words stay English on every tag, like the bill's
 * particulars (i18n decision D1; Legal Metrology rule 9 allows English or
 * Hindi in Devanagari). Only the product name follows the label printer's
 * language, when the menu has a translation and the device can draw it.
 */

export interface PriceTagRow {
  /** The variant id, else the item id: one row per SKU. */
  readonly key: string;
  readonly itemId: string;
  readonly variantId: string | null;
  readonly name: string;
  /** The item's `translations` (menu JSON), for a hi/mr name. */
  readonly translations?: unknown;
  /** "M / Navy"; null for an item without variants. */
  readonly variant: string | null;
  /** The size value (for the size chart's measurement), when an axis is the size. */
  readonly size: string | null;
  readonly sku: string | null;
  readonly barcode: string | null;
  /** Decimal strings, what the till charges: the variant's, else the item's. */
  readonly price: string;
  readonly mrp: string | null;
  /** Tags to print. */
  readonly qty: number;
}

/** An axis that holds sizes: key or label "size" (any case). */
function sizeAxisKey(item: Pick<CatalogItem, 'variantAxes'>): string | null {
  const axis = item.variantAxes.find((a) => /size/i.test(a.key) || /size/i.test(a.label));
  return axis?.key ?? null;
}

function variantText(item: Pick<CatalogItem, 'variantAxes'>, v: Pick<CatalogVariant, 'values'>) {
  const keys = item.variantAxes.map((a) => a.key);
  const parts = [
    ...keys,
    ...Object.keys(v.values)
      .filter((k) => !keys.includes(k))
      .sort(),
  ]
    .map((k) => v.values[k])
    .filter((x): x is string => typeof x === 'string' && x !== '');
  return parts.length ? parts.join(' / ') : null;
}

/** One row for a variant of `item`. */
export function priceTagRowForVariant(
  item: CatalogItem,
  variant: CatalogVariant,
  qty = 1,
): PriceTagRow {
  const sizeKey = sizeAxisKey(item);
  return {
    key: variant.id,
    itemId: item.id,
    variantId: variant.id,
    name: item.name,
    ...(item.translations !== undefined && { translations: item.translations }),
    variant: variantText(item, variant),
    size: sizeKey ? (variant.values[sizeKey] ?? null) : null,
    sku: variant.sku,
    barcode: variant.barcode,
    price: variant.price ?? item.price,
    // RX-13: a variant MRP of 0 means the item's.
    mrp: variant.mrp !== null && Number(variant.mrp) > 0 ? variant.mrp : item.mrp,
    qty,
  };
}

/** The rows for an item: one per variant (in grid order), or the item itself. */
export function priceTagRows(item: CatalogItem, qty = 1): PriceTagRow[] {
  if (item.variants.length > 0) {
    return [...item.variants]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((v) => priceTagRowForVariant(item, v, qty));
  }
  return [
    {
      key: item.id,
      itemId: item.id,
      variantId: null,
      name: item.name,
      ...(item.translations !== undefined && { translations: item.translations }),
      variant: null,
      size: null,
      sku: item.sku,
      barcode: item.barcode,
      price: item.price,
      mrp: item.mrp,
      qty,
    },
  ];
}

/** A document line that moved stock: GRN (RX-04) or transfer receive (RX-09/10). */
export interface PriceTagSourceLine {
  readonly catalogItemId: string | null;
  readonly variantId: string | null;
  /** Pieces to tag (received less damaged). */
  readonly qty: number;
}

export interface PriceTagResolution {
  readonly rows: PriceTagRow[];
  /** Lines with no catalog item or variant here: nothing to tag them with. */
  readonly unmatched: number;
}

/**
 * Rows for received stock: each line's catalog item/variant with its
 * quantity (whole pieces, at least 1), lines for the same SKU added
 * together. `items` are the catalog items the lines point at.
 */
export function priceTagRowsForLines(
  lines: readonly PriceTagSourceLine[],
  items: readonly CatalogItem[],
): PriceTagResolution {
  const byId = new Map(items.map((i) => [i.id, i]));
  const rows = new Map<string, PriceTagRow>();
  let unmatched = 0;
  for (const line of lines) {
    const qty = Math.floor(line.qty);
    if (qty < 1) continue;
    const item = line.catalogItemId ? byId.get(line.catalogItemId) : undefined;
    const variant = line.variantId
      ? item?.variants.find((v) => v.id === line.variantId)
      : undefined;
    const row = !item
      ? null
      : variant
        ? priceTagRowForVariant(item, variant, qty)
        : line.variantId || item.variants.length > 0
          ? null
          : priceTagRows(item, qty)[0]!;
    if (!row) {
      unmatched += 1;
      continue;
    }
    const prev = rows.get(row.key);
    rows.set(row.key, prev ? { ...prev, qty: prev.qty + qty } : row);
  }
  return { rows: [...rows.values()], unmatched };
}

/** The business identity a tag falls back on when a label setting is unset. */
export interface PriceTagBusiness {
  readonly name: string;
  /** One line: "12 MG Road, Pune 411001". */
  readonly address: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly currency: string;
}

export interface PriceTagOptions {
  /** The label printer's language: a hi/mr name when the menu has one. */
  readonly locale?: LunaLocale;
  /** Pre-packed goods: the month and year of manufacture (`2026-10`). */
  readonly manufactured?: string | null;
}

const MAKER_WORDS: Readonly<Record<LabelSettings['makerRole'], string>> = {
  manufacturer: 'Mfd by',
  marketer: 'Mktd by',
  packer: 'Packed by',
  importer: 'Imported by',
  brand_owner: 'Brand owner',
};

/** "Rs. 1,299.00" (`USD 12.00` for another currency): built-in printer fonts have no ₹. */
export function tagAmount(value: string | number, currency: string): string {
  const n = typeof value === 'number' ? value : Number(value);
  const digits = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(n) ? n : 0);
  return `${currency === 'INR' ? 'Rs.' : currency} ${digits}`;
}

/** "10/2026" from `2026-10`; null for anything else. */
function monthYear(value: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(value ?? '');
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[2]}/${m[1]}` : null;
}

/** True when the row has an MRP, as a price tag must. */
export const hasMrp = (row: Pick<PriceTagRow, 'mrp'>): boolean =>
  row.mrp !== null && Number(row.mrp) > 0;

/**
 * A row's tag. MRP "inclusive of all taxes" (rule 6(1)(e)); for a loose
 * garment (rule 26(f)) the size in cm from the size chart, maker and
 * customer care; the country of origin for imports; for pre-packed goods the
 * net quantity and month/year of manufacture. Without an MRP the tag shows
 * the price instead (the screen warns before printing).
 */
export function priceTagContent(
  row: PriceTagRow,
  settings: LabelSettings,
  business: PriceTagBusiness,
  options: PriceTagOptions = {},
): LabelContent {
  const cur = business.currency;
  const name = (options.locale && translatedName(row.translations, options.locale)) || row.name;
  const detail = [row.variant, row.sku].filter(Boolean).join(' · ') || null;
  const barcode = labelBarcodeFor(row.barcode) ?? labelBarcodeFor(row.sku);
  const mrp = hasMrp(row);
  const below = mrp && Number(row.price) > 0 && Number(row.price) < Number(row.mrp);

  const notes: string[] = [];
  const measure = labelSizeMeasure(settings, row.size);
  if (row.size && measure) notes.push(`Size: ${row.size} (${measure})`);
  if (settings.printMaker) {
    const makerName = settings.makerName ?? business.name;
    const address = settings.makerAddress ?? business.address;
    notes.push(
      `${MAKER_WORDS[settings.makerRole]}: ${[makerName, address].filter(Boolean).join(', ')}`,
    );
    const email = settings.careEmail ?? business.email;
    const phone = settings.carePhone ?? business.phone;
    const care = [email, phone].filter(Boolean).join(', ');
    if (care) notes.push(`Customer care: ${care}`);
  }
  if (settings.countryOfOrigin) notes.push(`Country of origin: ${settings.countryOfOrigin}`);
  if (settings.packaged) {
    notes.push(`Net qty: ${settings.netQuantity}`);
    const mfd = monthYear(options.manufactured);
    if (mfd) notes.push(`Mfd: ${mfd}`);
  }

  return {
    name,
    detail,
    barcode,
    mrp: mrp ? `MRP ${tagAmount(row.mrp!, cur)}` : `Price ${tagAmount(row.price, cur)}`,
    mrpNote: mrp ? '(Incl. of all taxes)' : null,
    price: below && settings.showPrice ? `Our price ${tagAmount(row.price, cur)}` : null,
    notes,
  };
}
