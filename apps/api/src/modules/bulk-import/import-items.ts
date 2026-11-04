import {
  IMPORT_LIMITS,
  splitImageUrls,
  type ImportRowAction,
} from '@ocopus/domain';
import { parseImageUrl } from 'src/lib/net';
import {
  CATALOG_MAX_PRICE,
  VARIANT_LIMITS,
  type MenuCategory,
  type MenuData,
  type MenuItem,
  type MenuItemVariant,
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
 * RX-16: item rows applied to a catalog draft. Pure: the dry run applies
 * them to a copy of the menu and reports; the apply runs the same function
 * on the draft `CatalogRepository` hands out under its lock, so the review
 * and the write can't disagree.
 *
 * - Rows are grouped into **styles** by style code (else by name). A style
 *   whose rows carry a size or colour becomes one item with variants (axes
 *   `size`, `colour`, in that order, only those the rows use); a style of
 *   one row with neither is a plain item with its own SKU and barcode.
 * - An existing item is found by any of its codes (SKU or barcode, the item's
 *   or a variant's), then by style code, then by name. Found: changed fields
 *   are updated, new sizes/colours added, nothing is ever removed. So the
 *   same file again changes nothing (each row is a skip).
 * - A SKU or barcode another item holds, a 13-digit barcode with a wrong
 *   check digit, a price above the MRP, a row without a size beside rows
 *   with one: that row is an error and the rest of its style still goes.
 */

export interface RowOutcome {
  line: number;
  action: ImportRowAction;
  /** What the row names, for the review table (a product name, a SKU). */
  label: string;
  /** Fields that change (updates). */
  changes?: string[];
  issues: RowIssue[];
  /** Problems that don't stop the row (an image URL that can't be used). */
  warnings?: RowIssue[];
}

/** The photo URLs a style asks for, fetched after the rows commit. */
export interface ItemImageRequest {
  itemId: string;
  /** The style's first row that names a usable URL. */
  line: number;
  label: string;
  urls: string[];
}

export interface ApplyItemsOptions {
  newId: () => string;
  now: string;
  /** CAT-3: a new category goes to the kitchen in food businesses. */
  requiresKitchen: boolean;
}

export interface ApplyItemsResult {
  outcomes: RowOutcome[];
  images: ItemImageRequest[];
  /** Items created or changed (for the write scope and stock links). */
  touchedItemIds: string[];
  categoriesCreated: number;
}

const AXES = [
  { key: 'size', label: 'Size' },
  { key: 'colour', label: 'Colour' },
] as const;

const FALLBACK_CATEGORY = 'Uncategorized';

interface StyleGroup {
  key: string;
  rows: ImportRecord[];
}

interface CodeHolder {
  item: MenuItem;
  variantId?: string;
}

/** Every SKU and barcode of the menu → the item (and variant) holding it. */
function codeIndex(items: readonly MenuItem[]): Map<string, CodeHolder> {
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

const lower = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

function groupStyles(records: readonly ImportRecord[]): StyleGroup[] {
  const groups = new Map<string, StyleGroup>();
  for (const r of records) {
    const key = lower(text(r, 'styleCode') ?? text(r, 'name'));
    if (!key) continue;
    const g = groups.get(key) ?? { key, rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** Row checks that need no catalog (prices, codes, duplicates in the file). */
export function checkItemRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, (r) => text(r, 'sku'), 'sku');
  flagDuplicates(records, (r) => text(r, 'barcode'), 'barcode');
  for (const r of records) {
    const price = num(r, 'price');
    const mrp = num(r, 'mrp');
    for (const [field, value] of [
      ['price', price],
      ['mrp', mrp],
    ] as const) {
      if (value === null) continue;
      if (value < 0) r.issues.push({ code: 'negative', field });
      else if (value > CATALOG_MAX_PRICE) {
        r.issues.push({ code: 'number_invalid', field });
      }
    }
    if (price !== null && mrp !== null && mrp > 0 && price > mrp) {
      r.issues.push({ code: 'price_above_mrp', field: 'price' });
    }
    const barcode = text(r, 'barcode');
    if (barcode && /^\d{13}$/.test(barcode) && !barcodeFormatOf(barcode)) {
      r.issues.push({ code: 'barcode_check_digit', field: 'barcode' });
    }
    for (const axis of ['size', 'colour']) {
      const v = text(r, axis);
      if (v && v.length > VARIANT_LIMITS.valueLength) {
        r.issues.push({
          code: 'too_long',
          field: axis,
          params: { max: VARIANT_LIMITS.valueLength },
        });
      }
    }
  }
}

/** The price a variant (or the item) sells at is above its MRP (TAX-2). */
function aboveMrp(
  item: Pick<MenuItem, 'price' | 'mrp'>,
  v: Pick<MenuItemVariant, 'price' | 'mrp'> = {},
): boolean {
  const price = v.price ?? item.price;
  const mrp = v.mrp ?? item.mrp;
  return !!mrp && mrp > 0 && price > mrp;
}

const ABOVE_MRP: RowIssue = { code: 'price_above_mrp', field: 'price' };

const isIssue = (x: MenuItem | RowIssue | null): x is RowIssue =>
  !!x && !('id' in x);

const labelOf = (r: ImportRecord) =>
  [text(r, 'name') ?? text(r, 'styleCode'), text(r, 'size'), text(r, 'colour')]
    .filter(Boolean)
    .join(' · ');

/** The usable URLs of a row's image cell, and how many weren't. */
function rowImageUrls(r: ImportRecord): { urls: string[]; bad: number } {
  const all = splitImageUrls(text(r, 'imageUrl'));
  const urls = all.filter(
    // Syntax only (http/https, a host, no credentials); the fetch applies
    // the address and port rules.
    (u) =>
      u.length <= IMPORT_LIMITS.maxUrlLength &&
      parseImageUrl(u, () => true) !== null,
  );
  return { urls, bad: all.length - urls.length };
}

class StyleApplier {
  readonly outcomes: RowOutcome[] = [];
  readonly images: ItemImageRequest[] = [];
  readonly touched = new Set<string>();
  categoriesCreated = 0;
  private codes: Map<string, CodeHolder>;
  private categories: Map<string, MenuCategory>;

  constructor(
    private readonly menu: MenuData,
    private readonly opts: ApplyItemsOptions,
  ) {
    this.codes = codeIndex(menu.items);
    this.categories = new Map(menu.categories.map((c) => [lower(c.name), c]));
  }

  private out(r: ImportRecord, o: Omit<RowOutcome, 'line' | 'label'>) {
    const warnings: RowIssue[] = [];
    if (o.action !== 'error') {
      const { bad } = rowImageUrls(r);
      if (bad) {
        warnings.push({
          code: 'image_url_invalid',
          field: 'imageUrl',
          params: { count: bad },
        });
      }
    }
    this.outcomes.push({
      line: r.line,
      label: labelOf(r),
      ...o,
      ...(warnings.length && { warnings }),
    });
  }

  /**
   * The photo a style asks for: every usable URL of its rows that went
   * through, in row order (the item holds one photo; the rest are fallbacks).
   */
  private noteImages(rows: readonly ImportRecord[], item: MenuItem) {
    const ok = new Set(
      this.outcomes.filter((o) => o.action !== 'error').map((o) => o.line),
    );
    const urls: string[] = [];
    let line = 0;
    for (const r of rows) {
      if (!ok.has(r.line)) continue;
      for (const u of rowImageUrls(r).urls) {
        if (!line) line = r.line;
        if (!urls.includes(u)) urls.push(u);
      }
    }
    if (!urls.length) return;
    if (urls.length > IMPORT_LIMITS.maxImageUrls) {
      const at = this.outcomes.find((o) => o.line === line);
      if (at) {
        at.warnings = [
          ...(at.warnings ?? []),
          {
            code: 'image_url_too_many',
            field: 'imageUrl',
            params: { max: IMPORT_LIMITS.maxImageUrls },
          },
        ];
      }
    }
    this.images.push({
      itemId: item.id,
      line,
      label: item.name,
      urls: urls.slice(0, IMPORT_LIMITS.maxImageUrls),
    });
  }

  private fail(r: ImportRecord, issues: RowIssue[]) {
    this.out(r, { action: 'error', issues });
  }

  /** The existing item a style names, or a reason it can't be one. */
  private findItem(g: StyleGroup): MenuItem | RowIssue | null {
    const style = lower(text(g.rows[0], 'styleCode'));
    // A code counts only on an item of this style (or any item when the
    // file has no style codes); a code another style holds is that row's
    // clash, not a reason to merge two styles.
    const holders = new Set<MenuItem>();
    for (const r of g.rows) {
      for (const c of [text(r, 'sku'), text(r, 'barcode')]) {
        const h = c ? this.codes.get(c.toLowerCase()) : undefined;
        if (h && (!style || lower(h.item.styleCode) === style)) {
          holders.add(h.item);
        }
      }
    }
    if (holders.size > 1) return { code: 'codes_split' };
    if (holders.size === 1) return [...holders][0];
    if (style) {
      return this.menu.items.find((i) => lower(i.styleCode) === style) ?? null;
    }
    const name = lower(text(g.rows[0], 'name'));
    return this.menu.items.find((i) => lower(i.name) === name) ?? null;
  }

  private category(name: string | null): string {
    const key = lower(name) || lower(FALLBACK_CATEGORY);
    const found = this.categories.get(key);
    if (found) return found.id;
    const c: MenuCategory = {
      id: this.opts.newId(),
      name: name?.trim() || FALLBACK_CATEGORY,
      sortOrder: this.menu.categories.length + 1,
      isActive: true,
      requiresKitchen: this.opts.requiresKitchen,
      createdAt: this.opts.now,
      updatedAt: this.opts.now,
    };
    this.menu.categories.push(c);
    this.categories.set(key, c);
    this.categoriesCreated++;
    return c.id;
  }

  /** A code on the row that another item (or another variant) holds. */
  private codeClash(
    r: ImportRecord,
    item: MenuItem | null,
    variantId: string | undefined,
  ): RowIssue | null {
    for (const field of ['sku', 'barcode'] as const) {
      const c = text(r, field);
      const h = c ? this.codes.get(c.toLowerCase()) : undefined;
      if (!h) continue;
      if (h.item !== item || (h.variantId ?? null) !== (variantId ?? null)) {
        return { code: 'code_taken', field, params: { product: h.item.name } };
      }
    }
    return null;
  }

  private remember(item: MenuItem) {
    for (const [k, h] of codeIndex([item])) this.codes.set(k, h);
  }

  apply(records: readonly ImportRecord[]) {
    const clean = records.filter((r) => {
      if (r.issues.length) this.fail(r, r.issues);
      return !r.issues.length;
    });
    for (const g of groupStyles(clean)) this.applyStyle(g);
    this.outcomes.sort((a, b) => a.line - b.line);
  }

  private applyStyle(g: StyleGroup) {
    const axes = AXES.filter((a) => g.rows.some((r) => text(r, a.key)));
    if (axes.length) {
      const ok = g.rows.filter((r) => {
        const missing = axes.find((a) => !text(r, a.key));
        if (missing) {
          this.fail(r, [{ code: 'axis_missing', field: missing.key }]);
        }
        return !missing;
      });
      if (!ok.length) return;
      g = { ...g, rows: ok };
    }
    const hit = this.findItem(g);
    if (isIssue(hit)) {
      for (const r of g.rows) this.fail(r, [hit]);
      return;
    }
    const found = hit;
    if (found?.isCombo) {
      for (const r of g.rows) this.fail(r, [{ code: 'combo_item' }]);
      return;
    }
    if (!axes.length && g.rows.length === 1 && !found?.variants?.length) {
      this.applyPlain(g.rows[0], found);
      return;
    }
    if (!axes.length && found?.variants?.length) {
      this.applyByCode(g, found);
      return;
    }
    if (!axes.length) {
      // Several rows of one style and no size or colour: nothing tells them apart.
      for (const r of g.rows.slice(found ? 0 : 1)) {
        this.fail(r, [{ code: 'axis_missing', field: 'size' }]);
      }
      if (!found) this.applyPlain(g.rows[0], null);
      return;
    }
    this.applyVariants(g, axes, found);
  }

  private itemFields(r: ImportRecord, item: MenuItem, creating: boolean) {
    const changes: string[] = [];
    const set = <K extends keyof MenuItem>(
      key: K,
      value: MenuItem[K] | null | undefined,
      field: string = key,
    ) => {
      if (value === null || value === undefined) return;
      if (item[key] === value) return;
      item[key] = value;
      if (!creating) changes.push(field);
    };
    set('price', num(r, 'price'));
    set('mrp', num(r, 'mrp') || undefined);
    set('taxCode', text(r, 'hsn'), 'hsn');
    set('customTaxRate', num(r, 'gstRate'), 'gstRate');
    set('description', text(r, 'description'));
    if (creating) {
      const style = text(r, 'styleCode');
      if (style) item.styleCode = style;
    }
    return changes;
  }

  private newItem(r: ImportRecord): MenuItem {
    const categoryId = this.category(text(r, 'category'));
    const item: MenuItem = {
      id: this.opts.newId(),
      name: text(r, 'name') ?? text(r, 'styleCode') ?? '',
      price: 0,
      categoryId,
      isAvailable: true,
      sortOrder:
        this.menu.items.filter((i) => i.categoryId === categoryId).length + 1,
      createdAt: this.opts.now,
      updatedAt: this.opts.now,
    };
    return item;
  }

  private applyPlain(r: ImportRecord, found: MenuItem | null) {
    const clash = this.codeClash(r, found, undefined);
    if (clash) return this.fail(r, [clash]);
    if (!found && num(r, 'price') === null) {
      return this.fail(r, [{ code: 'required', field: 'price' }]);
    }
    const item = found ? { ...found } : this.newItem(r);
    const changes = this.itemFields(r, item, !found);
    for (const field of ['sku', 'barcode'] as const) {
      const c = text(r, field);
      if (!c || item[field] === c) continue;
      item[field] = c;
      if (field === 'barcode') item.barcodeFormat = barcodeFormatOf(c);
      if (found) changes.push(field);
    }
    if (aboveMrp(item)) return this.fail(r, [ABOVE_MRP]);
    if (found && !changes.length) {
      this.out(r, { action: 'skip', issues: [] });
      this.noteImages([r], item);
      return;
    }
    this.commit(item, found);
    this.out(r, {
      action: found ? 'update' : 'create',
      ...(found && { changes }),
      issues: [],
    });
    this.noteImages([r], item);
  }

  /** Map our axis keys onto the item's own (by key or label). */
  private axisKeys(
    item: MenuItem,
    axes: ReadonlyArray<(typeof AXES)[number]>,
  ): Record<string, string> | null {
    if (!item.variants?.length) {
      return Object.fromEntries(axes.map((a) => [a.key, a.key]));
    }
    const own = item.variantAxes ?? [];
    if (own.length !== axes.length) return null;
    const out: Record<string, string> = {};
    for (const a of axes) {
      const m = own.find(
        (o) =>
          o.key === a.key ||
          lower(o.label) === lower(a.label) ||
          (a.key === 'colour' && ['color', 'colour'].includes(lower(o.label))),
      );
      if (!m) return null;
      out[a.key] = m.key;
    }
    return out;
  }

  private applyVariants(
    g: StyleGroup,
    axes: ReadonlyArray<(typeof AXES)[number]>,
    found: MenuItem | null,
  ) {
    const first = g.rows[0];
    if (!found && num(first, 'price') === null) {
      for (const r of g.rows) {
        this.fail(r, [{ code: 'required', field: 'price' }]);
      }
      return;
    }
    const item: MenuItem = found
      ? { ...found, variants: [...(found.variants ?? [])] }
      : this.newItem(first);
    const keys = this.axisKeys(item, axes);
    if (!keys) {
      for (const r of g.rows) this.fail(r, [{ code: 'axis_mismatch' }]);
      return;
    }
    // An existing style keeps its own price and MRP: each row prices its variant.
    const styleRow: ImportRecord = found
      ? { ...first, v: { ...first.v, price: null, mrp: null } }
      : first;
    const itemChanges = this.itemFields(styleRow, item, !found);
    if (!found || !item.variants?.length) {
      item.variantAxes = axes.map((a) => ({
        key: keys[a.key],
        label: a.label,
      }));
    }
    const variants = item.variants ?? [];
    const combo = (values: Record<string, string>) =>
      JSON.stringify(axes.map((a) => lower(values[keys[a.key]])));
    const byCombo = new Map(variants.map((v) => [combo(v.values), v]));
    const pending: Array<{
      r: ImportRecord;
      action: ImportRowAction;
      changes: string[];
    }> = [];
    for (const r of g.rows) {
      const values = Object.fromEntries(
        axes.map((a) => [keys[a.key], text(r, a.key)]),
      );
      const existing =
        this.variantByCode(item, r) ?? byCombo.get(combo(values)) ?? null;
      const clash = this.codeClash(r, found, existing?.id);
      if (clash) {
        this.fail(r, [clash]);
        continue;
      }
      if (!existing && variants.length >= VARIANT_LIMITS.variants) {
        this.fail(r, [
          { code: 'variant_limit', params: { max: VARIANT_LIMITS.variants } },
        ]);
        continue;
      }
      const v: MenuItemVariant = existing
        ? { ...existing }
        : { id: this.opts.newId(), values, sortOrder: variants.length };
      const changes = this.variantFields(r, item, v, !existing);
      if (aboveMrp(item, v)) {
        this.fail(r, [ABOVE_MRP]);
        continue;
      }
      if (existing) {
        variants[variants.indexOf(existing)] = v;
      } else {
        variants.push(v);
        byCombo.set(combo(values), v);
      }
      pending.push({
        r,
        action: existing ? (changes.length ? 'update' : 'skip') : 'create',
        changes,
      });
    }
    if (!pending.length) return;
    item.variants = variants;
    const anyChange =
      !found || itemChanges.length || pending.some((p) => p.action !== 'skip');
    if (anyChange) this.commit(item, found);
    pending.forEach((p, i) => {
      // The style's own changes (HSN, GST) are reported on its first row.
      const changes = [...(i === 0 ? itemChanges : []), ...p.changes];
      const action: ImportRowAction =
        p.action === 'skip' && changes.length ? 'update' : p.action;
      this.out(p.r, {
        action,
        ...(action === 'update' && { changes }),
        issues: [],
      });
    });
    this.noteImages(g.rows, item);
  }

  /** Rows without a size or colour that name an existing variant by its code (a price list). */
  private applyByCode(g: StyleGroup, found: MenuItem) {
    const item: MenuItem = { ...found, variants: [...(found.variants ?? [])] };
    const done: Array<{ r: ImportRecord; changes: string[] }> = [];
    for (const r of g.rows) {
      const existing = this.variantByCode(item, r);
      if (!existing) {
        this.fail(r, [{ code: 'axis_missing', field: 'size' }]);
        continue;
      }
      const v: MenuItemVariant = { ...existing };
      const changes = this.variantFields(r, item, v, false);
      if (aboveMrp(item, v)) {
        this.fail(r, [ABOVE_MRP]);
        continue;
      }
      item.variants[item.variants.indexOf(existing)] = v;
      done.push({ r, changes });
    }
    if (done.some((d) => d.changes.length)) this.commit(item, found);
    for (const d of done) {
      this.out(d.r, {
        action: d.changes.length ? 'update' : 'skip',
        ...(d.changes.length && { changes: d.changes }),
        issues: [],
      });
    }
    this.noteImages(g.rows, item);
  }

  private variantByCode(
    item: MenuItem,
    r: ImportRecord,
  ): MenuItemVariant | undefined {
    for (const c of [text(r, 'sku'), text(r, 'barcode')]) {
      const h = c ? this.codes.get(c.toLowerCase()) : undefined;
      if (h && h.item.id === item.id && h.variantId) {
        return item.variants?.find((v) => v.id === h.variantId);
      }
    }
    return undefined;
  }

  /** Price/MRP inherit the item's; codes are set when given. */
  private variantFields(
    r: ImportRecord,
    item: MenuItem,
    v: MenuItemVariant,
    isNew: boolean,
  ): string[] {
    const changes: string[] = [];
    const price = num(r, 'price');
    if (price !== null) {
      const want = price === item.price ? undefined : price;
      if ((v.price ?? item.price) !== price) changes.push('price');
      if (want === undefined) delete v.price;
      else v.price = want;
    }
    const mrp = num(r, 'mrp');
    if (mrp !== null && mrp > 0) {
      if ((v.mrp ?? item.mrp) !== mrp) changes.push('mrp');
      if (mrp === item.mrp) delete v.mrp;
      else v.mrp = mrp;
    }
    for (const field of ['sku', 'barcode'] as const) {
      const c = text(r, field);
      if (!c || v[field] === c) continue;
      v[field] = c;
      if (field === 'barcode') {
        const fmt = barcodeFormatOf(c);
        if (fmt) v.barcodeFormat = fmt;
        else delete v.barcodeFormat;
      }
      changes.push(field);
    }
    delete v.version;
    return isNew ? [] : changes;
  }

  private commit(item: MenuItem, found: MenuItem | null) {
    item.updatedAt = this.opts.now;
    delete item.version;
    if (found) {
      const at = this.menu.items.indexOf(found);
      this.menu.items[at] = item;
    } else {
      this.menu.items.push(item);
    }
    this.touched.add(item.id);
    this.remember(item);
  }
}

/**
 * Apply item rows to `menu` (mutated). Rows already carrying issues are
 * errors; the rest are grouped into styles and created, updated or skipped.
 */
export function applyItemRows(
  menu: MenuData,
  records: readonly ImportRecord[],
  opts: ApplyItemsOptions,
): ApplyItemsResult {
  const a = new StyleApplier(menu, opts);
  a.apply(records);
  return {
    outcomes: a.outcomes,
    images: a.images,
    touchedItemIds: [...a.touched],
    categoriesCreated: a.categoriesCreated,
  };
}
