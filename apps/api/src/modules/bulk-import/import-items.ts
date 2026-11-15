import { IMPORT_LIMITS, type ImportRowAction } from '@ocopus/domain';
import {
  VARIANT_LIMITS,
  type MenuCategory,
  type MenuData,
  type MenuItem,
  type MenuItemVariant,
} from 'src/modules/menu';
import { normaliseStyleCode } from 'src/modules/catalog';
import {
  ABOVE_MRP,
  AXES,
  FALLBACK_CATEGORY,
  aboveMrp,
  axisKeys,
  codeIndex,
  groupStyles,
  itemFields,
  labelOf,
  lower,
  newCodes,
  rowImageUrls,
  setCode,
  variantFields,
  type Axis,
  type AxisMap,
  type CodeHolder,
  type StyleGroup,
} from './import-item-rows';
import { num, text, type ImportRecord, type RowIssue } from './import-records';

export { checkItemRows } from './import-item-rows';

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

const isIssue = (x: MenuItem | RowIssue | null): x is RowIssue =>
  !!x && !('id' in x);

/** A variant row placed in its style, waiting for the style to commit. */
interface Placed {
  r: ImportRecord;
  action: ImportRowAction;
  changes: string[];
}

const placedAction = (
  existing: unknown,
  changes: readonly string[],
): ImportRowAction => {
  if (!existing) return 'create';
  return changes.length ? 'update' : 'skip';
};

/** Whether a style with variants changed at all (else nothing is written). */
function styleChanged(
  found: MenuItem | null,
  itemChanges: string[],
  placed: Placed[],
) {
  if (!found || itemChanges.length) return true;
  return placed.some((p) => p.action !== 'skip');
}

/** A style's variants by their axis values (case-insensitive). */
class VariantSet {
  readonly variants: MenuItemVariant[];
  private readonly byCombo: Map<string, MenuItemVariant>;

  constructor(
    item: MenuItem,
    private readonly map: AxisMap,
  ) {
    this.variants = item.variants ?? [];
    this.byCombo = new Map(this.variants.map((v) => [this.combo(v.values), v]));
  }

  private combo(values: Record<string, string>) {
    return JSON.stringify(
      this.map.axes.map((a) => lower(values[this.map.keys[a.key]])),
    );
  }

  valuesOf(r: ImportRecord): Record<string, string> {
    return Object.fromEntries(
      this.map.axes.map((a) => [this.map.keys[a.key], text(r, a.key)]),
    );
  }

  find(values: Record<string, string>) {
    return this.byCombo.get(this.combo(values));
  }

  get full() {
    return this.variants.length >= VARIANT_LIMITS.variants;
  }

  put(existing: MenuItemVariant | null, v: MenuItemVariant) {
    if (existing) {
      this.variants[this.variants.indexOf(existing)] = v;
      return;
    }
    this.variants.push(v);
    this.byCombo.set(this.combo(v.values), v);
  }
}

/** A code holder counts for this style (any item when the file has no style codes). */
const ofStyle = (h: CodeHolder, style: string) =>
  !style || normaliseStyleCode(h.item.styleCode) === style;

const plainAction = (
  found: MenuItem | null,
  changed: boolean,
): ImportRowAction => {
  if (!found) return 'create';
  return changed ? 'update' : 'skip';
};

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

  // ── Outcomes ─────────────────────────────────────────────────────────

  private out(r: ImportRecord, o: Omit<RowOutcome, 'line' | 'label'>) {
    const bad = o.action === 'error' ? 0 : rowImageUrls(r).bad;
    const warnings: RowIssue[] = bad
      ? [
          {
            code: 'image_url_invalid',
            field: 'imageUrl',
            params: { count: bad },
          },
        ]
      : [];
    this.outcomes.push({
      line: r.line,
      label: labelOf(r),
      ...o,
      ...(warnings.length && { warnings }),
    });
  }

  private fail(r: ImportRecord, issues: RowIssue[]) {
    this.out(r, { action: 'error', issues });
  }

  private failAll(g: StyleGroup, issue: RowIssue) {
    for (const r of g.rows) this.fail(r, [issue]);
  }

  // ── Photos ───────────────────────────────────────────────────────────

  /** Every usable URL of the rows that went through, in row order, and the first such row. */
  private styleUrls(rows: readonly ImportRecord[]): {
    urls: string[];
    line: number;
  } {
    const ok = new Set(
      this.outcomes.filter((o) => o.action !== 'error').map((o) => o.line),
    );
    const urls: string[] = [];
    let line = 0;
    for (const r of rows.filter((x) => ok.has(x.line))) {
      const own = rowImageUrls(r).urls;
      if (own.length && !line) line = r.line;
      urls.push(...own.filter((u) => !urls.includes(u)));
    }
    return { urls, line };
  }

  private warnTooMany(line: number) {
    const at = this.outcomes.find((o) => o.line === line);
    if (!at) return;
    at.warnings = [
      ...(at.warnings ?? []),
      {
        code: 'image_url_too_many',
        field: 'imageUrl',
        params: { max: IMPORT_LIMITS.maxImageUrls },
      },
    ];
  }

  /**
   * The photo a style asks for: every usable URL of its rows that went
   * through, in row order (the item holds one photo; the rest are fallbacks).
   */
  private noteImages(rows: readonly ImportRecord[], item: MenuItem) {
    const { urls, line } = this.styleUrls(rows);
    if (!urls.length) return;
    if (urls.length > IMPORT_LIMITS.maxImageUrls) this.warnTooMany(line);
    this.images.push({
      itemId: item.id,
      line,
      label: item.name,
      urls: urls.slice(0, IMPORT_LIMITS.maxImageUrls),
    });
  }

  // ── The catalog ──────────────────────────────────────────────────────

  private holder(code: string | null): CodeHolder | undefined {
    return code ? this.codes.get(code.toLowerCase()) : undefined;
  }

  /**
   * The items a style's codes name. A code counts only on an item of this
   * style (or any item when the file has no style codes); a code another
   * style holds is that row's clash, not a reason to merge two styles.
   */
  private holders(g: StyleGroup, style: string): Set<MenuItem> {
    const out = new Set<MenuItem>();
    for (const r of g.rows) {
      for (const h of [
        this.holder(text(r, 'sku')),
        this.holder(text(r, 'barcode')),
      ]) {
        if (h && ofStyle(h, style)) out.add(h.item);
      }
    }
    return out;
  }

  /** The existing item a style names, or a reason it can't be one. */
  private findItem(g: StyleGroup): MenuItem | RowIssue | null {
    // CQ-29: an existing style is found without case or spaces, so the file
    // updates it instead of adding a second item with the same code.
    const style = normaliseStyleCode(text(g.rows[0], 'styleCode'));
    const holders = this.holders(g, style);
    if (holders.size > 1) return { code: 'codes_split' };
    if (holders.size === 1) return [...holders][0];
    const match = style
      ? (i: MenuItem) => normaliseStyleCode(i.styleCode) === style
      : (i: MenuItem) => lower(i.name) === lower(text(g.rows[0], 'name'));
    return this.menu.items.find(match) ?? null;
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
      const h = this.holder(text(r, field));
      if (!h) continue;
      const same =
        h.item === item && (h.variantId ?? null) === (variantId ?? null);
      if (!same)
        return { code: 'code_taken', field, params: { product: h.item.name } };
    }
    return null;
  }

  private newItem(r: ImportRecord): MenuItem {
    const categoryId = this.category(text(r, 'category'));
    return {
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
  }

  private commit(item: MenuItem, found: MenuItem | null) {
    item.updatedAt = this.opts.now;
    delete item.version;
    if (found) this.menu.items[this.menu.items.indexOf(found)] = item;
    else this.menu.items.push(item);
    this.touched.add(item.id);
    for (const [k, h] of codeIndex([item])) this.codes.set(k, h);
  }

  // ── Styles ───────────────────────────────────────────────────────────

  apply(records: readonly ImportRecord[]) {
    const clean = records.filter((r) => {
      if (r.issues.length) this.fail(r, r.issues);
      return !r.issues.length;
    });
    for (const g of groupStyles(clean)) this.applyStyle(g);
    this.outcomes.sort((a, b) => a.line - b.line);
  }

  /** Rows that carry every axis the style uses (the others are errors). */
  private withAxes(
    rows: readonly ImportRecord[],
    axes: readonly Axis[],
  ): ImportRecord[] {
    return rows.filter((r) => {
      const missing = axes.find((a) => !text(r, a.key));
      if (missing) this.fail(r, [{ code: 'axis_missing', field: missing.key }]);
      return !missing;
    });
  }

  /** A style that can't be an item at all (codes of two items, a combo). */
  private refused(g: StyleGroup, hit: MenuItem | RowIssue | null): boolean {
    if (isIssue(hit)) {
      this.failAll(g, hit);
      return true;
    }
    if (!hit?.isCombo) return false;
    this.failAll(g, { code: 'combo_item' });
    return true;
  }

  private applyStyle(group: StyleGroup) {
    const axes = AXES.filter((a) => group.rows.some((r) => text(r, a.key)));
    const rows = axes.length ? this.withAxes(group.rows, axes) : group.rows;
    if (!rows.length) return;
    const g = { ...group, rows };
    const hit = this.findItem(g);
    if (this.refused(g, hit)) return;
    const found = hit as MenuItem | null;
    if (axes.length) this.applyVariants(g, axes, found);
    else this.applyWithoutAxes(g, found);
  }

  private applyWithoutAxes(g: StyleGroup, found: MenuItem | null) {
    if (found?.variants?.length) return this.applyByCode(g, found);
    if (g.rows.length === 1) return this.applyPlain(g.rows[0], found);
    // Several rows of one style and no size or colour: nothing tells them apart.
    for (const r of g.rows.slice(found ? 0 : 1)) {
      this.fail(r, [{ code: 'axis_missing', field: 'size' }]);
    }
    if (!found) this.applyPlain(g.rows[0], null);
  }

  // ── Plain items ──────────────────────────────────────────────────────

  private plainRefusal(
    r: ImportRecord,
    found: MenuItem | null,
  ): RowIssue | null {
    const clash = this.codeClash(r, found, undefined);
    if (clash) return clash;
    return !found && num(r, 'price') === null
      ? { code: 'required', field: 'price' }
      : null;
  }

  /** The plain item with the row's fields and codes; returns what changed. */
  private plainFields(
    r: ImportRecord,
    item: MenuItem,
    found: MenuItem | null,
  ): string[] {
    const changes = itemFields(r, item, !found);
    for (const [field, code] of newCodes(r, item)) {
      setCode(item, field, code);
      changes.push(field);
    }
    return found ? changes : [];
  }

  private applyPlain(r: ImportRecord, found: MenuItem | null) {
    const refusal = this.plainRefusal(r, found);
    if (refusal) return this.fail(r, [refusal]);
    const item = found ? { ...found } : this.newItem(r);
    const changes = this.plainFields(r, item, found);
    if (aboveMrp(item)) return this.fail(r, [ABOVE_MRP]);
    const changed = !found || changes.length > 0;
    if (changed) this.commit(item, found);
    const action = plainAction(found, changed);
    this.out(r, {
      action,
      ...(action === 'update' && { changes }),
      issues: [],
    });
    this.noteImages([r], item);
  }

  // ── Variants ─────────────────────────────────────────────────────────

  /** The style's own fields; an existing style keeps its price and MRP. */
  private styleFields(
    first: ImportRecord,
    item: MenuItem,
    found: MenuItem | null,
    map: AxisMap,
  ) {
    const row: ImportRecord = found
      ? { ...first, v: { ...first.v, price: null, mrp: null } }
      : first;
    const changes = itemFields(row, item, !found);
    if (!found || !item.variants?.length) {
      item.variantAxes = map.axes.map((a) => ({
        key: map.keys[a.key],
        label: a.label,
      }));
    }
    return changes;
  }

  private placeIssue(
    r: ImportRecord,
    found: MenuItem | null,
    existing: MenuItemVariant | null,
    set: VariantSet,
  ): RowIssue | null {
    const clash = this.codeClash(r, found, existing?.id);
    if (clash) return clash;
    return !existing && set.full
      ? { code: 'variant_limit', params: { max: VARIANT_LIMITS.variants } }
      : null;
  }

  /** One variant row into the style's set; null when the row is an error. */
  private place(
    r: ImportRecord,
    item: MenuItem,
    found: MenuItem | null,
    set: VariantSet,
  ): Placed | null {
    const values = set.valuesOf(r);
    const existing = this.variantByCode(item, r) ?? set.find(values) ?? null;
    const issue = this.placeIssue(r, found, existing, set);
    if (issue) {
      this.fail(r, [issue]);
      return null;
    }
    const v: MenuItemVariant = existing
      ? { ...existing }
      : { id: this.opts.newId(), values, sortOrder: set.variants.length };
    const changes = variantFields(r, item, v, !existing);
    if (aboveMrp(item, v)) {
      this.fail(r, [ABOVE_MRP]);
      return null;
    }
    set.put(existing, v);
    return { r, action: placedAction(existing, changes), changes };
  }

  private applyVariants(
    g: StyleGroup,
    axes: readonly Axis[],
    found: MenuItem | null,
  ) {
    const first = g.rows[0];
    if (!found && num(first, 'price') === null) {
      return this.failAll(g, { code: 'required', field: 'price' });
    }
    const item: MenuItem = found
      ? { ...found, variants: [...(found.variants ?? [])] }
      : this.newItem(first);
    const keys = axisKeys(item, axes);
    if (!keys) return this.failAll(g, { code: 'axis_mismatch' });
    const map: AxisMap = { axes, keys };
    const itemChanges = this.styleFields(first, item, found, map);
    const set = new VariantSet(item, map);
    const placed = g.rows
      .map((r) => this.place(r, item, found, set))
      .filter((p): p is Placed => !!p);
    if (!placed.length) return;
    item.variants = set.variants;
    if (styleChanged(found, itemChanges, placed)) this.commit(item, found);
    // The style's own changes (HSN, GST) are reported on its first row.
    placed.forEach((p, i) => this.report(p, i === 0 ? itemChanges : []));
    this.noteImages(g.rows, item);
  }

  private report(p: Placed, styleChanges: readonly string[]) {
    const changes = [...styleChanges, ...p.changes];
    const action: ImportRowAction =
      p.action === 'skip' && changes.length ? 'update' : p.action;
    this.out(p.r, {
      action,
      ...(action === 'update' && { changes }),
      issues: [],
    });
  }

  /** Rows without a size or colour that name an existing variant by its code (a price list). */
  private applyByCode(g: StyleGroup, found: MenuItem) {
    const item: MenuItem = { ...found, variants: [...(found.variants ?? [])] };
    const done = g.rows
      .map((r) => this.priceVariant(r, item))
      .filter((d): d is { r: ImportRecord; changes: string[] } => !!d);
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

  private priceVariant(r: ImportRecord, item: MenuItem) {
    const existing = this.variantByCode(item, r);
    if (!existing) {
      this.fail(r, [{ code: 'axis_missing', field: 'size' }]);
      return null;
    }
    const v: MenuItemVariant = { ...existing };
    const changes = variantFields(r, item, v, false);
    if (aboveMrp(item, v)) {
      this.fail(r, [ABOVE_MRP]);
      return null;
    }
    item.variants[item.variants.indexOf(existing)] = v;
    return { r, changes };
  }

  private variantByCode(
    item: MenuItem,
    r: ImportRecord,
  ): MenuItemVariant | undefined {
    for (const h of [
      this.holder(text(r, 'sku')),
      this.holder(text(r, 'barcode')),
    ]) {
      if (h?.variantId && h.item.id === item.id) {
        return item.variants?.find((v) => v.id === h.variantId);
      }
    }
    return undefined;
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
