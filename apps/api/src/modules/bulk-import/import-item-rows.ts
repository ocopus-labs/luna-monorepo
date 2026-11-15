import { IMPORT_LIMITS, splitImageUrls } from '@ocopus/domain';
import { parseImageUrl } from 'src/lib/net';
import { normaliseStyleCode } from 'src/modules/catalog';
import {
  CATALOG_MAX_PRICE,
  VARIANT_LIMITS,
  type MenuItem,
  type MenuItemVariant,
  type MenuItemVariantAxis,
} from 'src/modules/menu';
import {
  barcodeFormatOf,
  flagDuplicates,
  num,
  text,
  type ImportRecord,
  type RowIssue,
} from './import-records';

/**
 * RX-16: the pure parts of the item planner (`import-items.ts`): reading a
 * row's fields onto an item or variant, the row checks that need no
 * catalog, styles, codes and image URLs.
 */

export const AXES = [
  { key: 'size', label: 'Size' },
  { key: 'colour', label: 'Colour' },
] as const;

export type Axis = (typeof AXES)[number];

/** The axes a style uses and the item's own key for each. */
export interface AxisMap {
  axes: readonly Axis[];
  keys: Record<string, string>;
}

export const FALLBACK_CATEGORY = 'Uncategorized';

export const lower = (s: string | null | undefined) =>
  (s ?? '').trim().toLowerCase();

export interface StyleGroup {
  key: string;
  rows: ImportRecord[];
}

export interface CodeHolder {
  item: MenuItem;
  variantId?: string;
}

/** Every SKU and barcode of the menu → the item (and variant) holding it. */
export function codeIndex(items: readonly MenuItem[]): Map<string, CodeHolder> {
  const out = new Map<string, CodeHolder>();
  const put = (code: string | undefined, h: CodeHolder) => {
    if (code) out.set(code.toLowerCase(), h);
  };
  for (const item of items) {
    put(item.sku, { item });
    put(item.barcode, { item });
    for (const v of item.variants ?? []) {
      put(v.sku, { item, variantId: v.id });
      put(v.barcode, { item, variantId: v.id });
    }
  }
  return out;
}

export function groupStyles(records: readonly ImportRecord[]): StyleGroup[] {
  const groups = new Map<string, StyleGroup>();
  for (const r of records) {
    // CQ-29: style codes compare without case or spaces, as the catalog's.
    const style = text(r, 'styleCode');
    const key = style ? normaliseStyleCode(style) : lower(text(r, 'name'));
    if (!key) continue;
    const g = groups.get(key) ?? { key, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()];
}

// ── Row checks (no catalog) ───────────────────────────────────────────

function amountIssue(field: 'price' | 'mrp', value: number | null): RowIssue[] {
  if (value === null) return [];
  if (value < 0) return [{ code: 'negative', field }];
  return value > CATALOG_MAX_PRICE ? [{ code: 'number_invalid', field }] : [];
}

/** A price above the MRP (an MRP of 0 is none). */
function exceedsMrp(
  price: number | null | undefined,
  mrp: number | null | undefined,
) {
  if (price === null || price === undefined) return false;
  if (!mrp || mrp <= 0) return false;
  return price > mrp;
}

export const ABOVE_MRP: RowIssue = { code: 'price_above_mrp', field: 'price' };

function checkDigitIssue(r: ImportRecord): RowIssue[] {
  const barcode = text(r, 'barcode');
  if (!barcode || !/^\d{13}$/.test(barcode)) return [];
  return barcodeFormatOf(barcode)
    ? []
    : [{ code: 'barcode_check_digit', field: 'barcode' }];
}

function axisLengthIssues(r: ImportRecord): RowIssue[] {
  return ['size', 'colour']
    .filter((axis) => (text(r, axis)?.length ?? 0) > VARIANT_LIMITS.valueLength)
    .map((field) => ({
      code: 'too_long',
      field,
      params: { max: VARIANT_LIMITS.valueLength },
    }));
}

function rowChecks(r: ImportRecord): RowIssue[] {
  const price = num(r, 'price');
  const mrp = num(r, 'mrp');
  return [
    ...amountIssue('price', price),
    ...amountIssue('mrp', mrp),
    ...(exceedsMrp(price, mrp) ? [ABOVE_MRP] : []),
    ...checkDigitIssue(r),
    ...axisLengthIssues(r),
  ];
}

/** Row checks that need no catalog (prices, codes, duplicates in the file). */
export function checkItemRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, (r) => text(r, 'sku'), 'sku');
  flagDuplicates(records, (r) => text(r, 'barcode'), 'barcode');
  for (const r of records) r.issues.push(...rowChecks(r));
}

/** The price a variant (or the item) sells at is above its MRP (TAX-2). */
export function aboveMrp(
  item: Pick<MenuItem, 'price' | 'mrp'>,
  v: Pick<MenuItemVariant, 'price' | 'mrp'> = {},
): boolean {
  return exceedsMrp(v.price ?? item.price, v.mrp ?? item.mrp);
}

export const labelOf = (r: ImportRecord) =>
  [text(r, 'name') ?? text(r, 'styleCode'), text(r, 'size'), text(r, 'colour')]
    .filter(Boolean)
    .join(' · ');

/** Syntax only (http/https, a host, no credentials); the fetch applies the address and port rules. */
const usableUrl = (u: string) =>
  u.length <= IMPORT_LIMITS.maxUrlLength &&
  parseImageUrl(u, () => true) !== null;

/** The usable URLs of a row's image cell, and how many weren't. */
export function rowImageUrls(r: ImportRecord): { urls: string[]; bad: number } {
  const all = splitImageUrls(text(r, 'imageUrl'));
  const urls = all.filter(usableUrl);
  return { urls, bad: all.length - urls.length };
}

// ── Fields onto an item or a variant ──────────────────────────────────

type ItemRead = [keyof MenuItem, (r: ImportRecord) => unknown, string];

const ITEM_READS: readonly ItemRead[] = [
  ['price', (r) => num(r, 'price'), 'price'],
  ['mrp', (r) => num(r, 'mrp') || undefined, 'mrp'],
  ['taxCode', (r) => text(r, 'hsn'), 'hsn'],
  ['customTaxRate', (r) => num(r, 'gstRate'), 'gstRate'],
  ['description', (r) => text(r, 'description'), 'description'],
];

/**
 * The item-level fields a row gives, set on `item`; returns the file's
 * field keys that changed (none when creating).
 */
export function itemFields(
  r: ImportRecord,
  item: MenuItem,
  creating: boolean,
): string[] {
  const target = item as unknown as Record<string, unknown>;
  const changes: string[] = [];
  for (const [key, read, field] of ITEM_READS) {
    const value = read(r);
    if (value === null || value === undefined) continue;
    if (target[key] === value) continue;
    target[key] = value;
    changes.push(field);
  }
  const style = text(r, 'styleCode');
  if (creating && style) item.styleCode = style;
  return creating ? [] : changes;
}

/** The variant's price or MRP a row gives (an MRP of 0 is none). */
const VARIANT_AMOUNTS: ReadonlyArray<
  ['price' | 'mrp', (r: ImportRecord) => number | null]
> = [
  ['price', (r) => num(r, 'price')],
  ['mrp', (r) => (num(r, 'mrp') > 0 ? num(r, 'mrp') : null)],
];

/** Set a variant's price or MRP: absent when it is the item's own. */
function variantAmounts(
  r: ImportRecord,
  item: MenuItem,
  v: MenuItemVariant,
): string[] {
  const changes: string[] = [];
  for (const [field, read] of VARIANT_AMOUNTS) {
    const value = read(r);
    if (value === null) continue;
    if ((v[field] ?? item[field]) !== value) changes.push(field);
    if (value === item[field]) delete v[field];
    else v[field] = value;
  }
  return changes;
}

/** Set a SKU or barcode the row gives (a barcode with its GS1 format). */
export function setCode(
  target: Pick<MenuItemVariant, 'sku' | 'barcode' | 'barcodeFormat'>,
  field: 'sku' | 'barcode',
  code: string,
): void {
  target[field] = code;
  if (field !== 'barcode') return;
  const fmt = barcodeFormatOf(code);
  if (fmt) target.barcodeFormat = fmt;
  else delete target.barcodeFormat;
}

/** The codes a row gives that differ from `target`'s. */
export function newCodes(
  r: ImportRecord,
  target: Pick<MenuItemVariant, 'sku' | 'barcode'>,
): Array<['sku' | 'barcode', string]> {
  return (['sku', 'barcode'] as const)
    .map((field): ['sku' | 'barcode', string | null] => [field, text(r, field)])
    .filter(
      (pair): pair is ['sku' | 'barcode', string] =>
        !!pair[1] && target[pair[0]] !== pair[1],
    );
}

/** Price/MRP inherit the item's; codes are set when given. */
export function variantFields(
  r: ImportRecord,
  item: MenuItem,
  v: MenuItemVariant,
  isNew: boolean,
): string[] {
  const changes = variantAmounts(r, item, v);
  for (const [field, code] of newCodes(r, v)) {
    setCode(v, field, code);
    changes.push(field);
  }
  delete v.version;
  return isNew ? [] : changes;
}

/** Our axis is the item's (same key, same label, colour/color). */
function sameAxis(own: MenuItemVariantAxis, a: Axis): boolean {
  if (own.key === a.key) return true;
  const label = lower(own.label);
  if (label === lower(a.label)) return true;
  return a.key === 'colour' && ['color', 'colour'].includes(label);
}

/** Map our axis keys onto the item's own (by key or label), or null. */
export function axisKeys(
  item: MenuItem,
  axes: readonly Axis[],
): Record<string, string> | null {
  if (!item.variants?.length)
    return Object.fromEntries(axes.map((a) => [a.key, a.key]));
  const own = item.variantAxes ?? [];
  if (own.length !== axes.length) return null;
  const out: Record<string, string> = {};
  for (const a of axes) {
    const m = own.find((o) => sameAxis(o, a));
    if (!m) return null;
    out[a.key] = m.key;
  }
  return out;
}
