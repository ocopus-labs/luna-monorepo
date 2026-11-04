import type {
  MenuCategory,
  MenuGroup,
  MenuItem,
  MenuItemModifier,
  MenuResponse,
  ModifierGroup,
  POSTab,
} from 'src/modules/menu';

/**
 * The relational catalog's shape library (CAT-2, foundations plan §3.6,
 * §3.8): pure functions between the wire menu (`MenuData`, once stored as
 * the JSON menu blob, retired by CAT-7a) and the catalog rows (CAT-1
 * tables).
 *
 * - `explodeMenu(menuData, ctx)` → the rows, the fields not carried over
 *   (`leftovers`, for `catalog_backfill_leftovers`) and the gate counts
 *   G1–G7 the backfill dry run reports.
 * - `assembleMenu(rows, overrides?)` → the exact `GET …/menu` response
 *   (`MenuResponse`): inline option groups become `modifiers.sizes /
 *   spiceLevels / addOns`, the food extension gives back `preparation` /
 *   `removals` and the veg flags, the service extension is flattened onto the
 *   item.
 *
 * Every id is kept (items, categories, library groups, options, quick
 * groups, POS tabs). Inline lists get the deterministic group id
 * `inl:<itemId>:<slot>`, which never reaches the wire.
 *
 * Representation in a `RowSet`: money and other decimals are canonical
 * decimal strings (`"120"`, `"33.33"`, lossless for numeric(14,4));
 * timestamps are UTC ISO strings with milliseconds; a SQL NULL is an absent
 * key. The same shape comes back from the database (`loadCatalogRows`), so
 * written rows can be compared with exploded ones.
 *
 * What the round trip does NOT preserve is spelled out by the parity
 * normaliser (`catalog-normalise.ts`); everything else is exact.
 */

type Loose = Record<string, unknown>;

export const INLINE_SLOTS = ['sizes', 'spiceLevels', 'addOns'] as const;
export type InlineSlot = (typeof INLINE_SLOTS)[number];

/** The id of an item's inline option list. Never on the wire. */
export const inlineGroupId = (itemId: string, slot: InlineSlot): string =>
  `inl:${itemId}:${slot}`;
export const isInlineGroupId = (id: string): boolean => id.startsWith('inl:');

/**
 * The category of an item whose JSON had no `categoryId` (the column is NOT
 * NULL). A hidden placeholder; the item goes back on the wire without a
 * `categoryId`. No server ever mints this id (they are uuids).
 */
export const NO_CATEGORY_ID = '__none__';

/** Stored for a JSON timestamp that was absent; omitted again on assembly. */
export const ABSENT_TIMESTAMP = '1970-01-01T00:00:00.000Z';

// ── Rows ────────────────────────────────────────────────────────────────

export interface CatalogHeadInfo {
  revision: number;
  menuVersion: number;
  lastPublished?: string;
}

export interface CategoryRow {
  catalogId: string;
  id: string;
  name: string;
  description?: string;
  translations?: unknown;
  image?: string;
  sortOrder: number;
  isActive: boolean;
  requiresKitchen?: boolean;
  createdAt: string;
  updatedAt: string;
  /** Optimistic-concurrency version (CAT-3); loaded only by the writer. */
  version?: number;
}

export interface ItemRow {
  catalogId: string;
  id: string;
  categoryId: string;
  name: string;
  description?: string;
  translations?: unknown;
  image?: string;
  /** Who to credit for a photo from a public product database. */
  imageCredit?: string;
  price: string;
  mrp?: string;
  isAvailable?: boolean;
  isCombo: boolean;
  requiresKitchen?: boolean;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: string;
  barcode?: string;
  barcodeFormat?: string;
  sku?: string;
  styleCode?: string;
  sortOrder: number;
  /** Set only on placeholders the backfill creates for dangling references. */
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
  /** Optimistic-concurrency version (CAT-3); loaded only by the writer. */
  version?: number;
}

export interface FoodRow {
  catalogId: string;
  itemId: string;
  isVegetarian?: boolean;
  isVegan?: boolean;
  isGlutenFree?: boolean;
  preparationTime?: number;
  foodCost?: string;
  /** NULL (absent) ≠ empty: `modifiers.preparation: []` round-trips. */
  preparation?: string[];
  removals?: string[];
}

export interface ServiceRow {
  catalogId: string;
  itemId: string;
  durationMinutes?: number;
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  requiresResource?: boolean;
  commissionType?: string;
  commissionValue?: string;
}

export interface ServiceStaffRow {
  businessId: string;
  catalogId: string;
  itemId: string;
  businessUserId: string;
}

export interface ServiceResourceRow {
  businessId: string;
  catalogId: string;
  itemId: string;
  resourceId: string;
}

export interface ComboRow {
  catalogId: string;
  comboItemId: string;
  position: number;
  componentItemId: string;
  quantity: string;
  name: string;
}

export interface OptionGroupRow {
  catalogId: string;
  id: string;
  ownerItemId?: string;
  legacySlot?: InlineSlot;
  name: string;
  translations?: unknown;
  required: boolean;
  multiSelect: boolean;
  minSelections?: number;
  maxSelections?: number;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** Optimistic-concurrency version (CAT-3); loaded only by the writer. */
  version?: number;
}

export interface OptionRow {
  catalogId: string;
  id: string;
  groupId: string;
  name: string;
  translations?: unknown;
  price: string;
  isDefault?: boolean;
  isAvailable?: boolean;
  sortOrder: number;
  version?: number;
}

export interface ItemOptionGroupRow {
  catalogId: string;
  itemId: string;
  groupId: string;
  position: number;
}

export interface GroupRow {
  catalogId: string;
  id: string;
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /** Optimistic-concurrency version (CAT-3); loaded only by the writer. */
  version?: number;
}

export interface GroupItemRow {
  catalogId: string;
  groupId: string;
  itemId: string;
  position: number;
}

/** CAT-9: one axis an item's variants are told apart by. */
export interface ItemAxisRow {
  catalogId: string;
  itemId: string;
  key: string;
  label: string;
  position: number;
}

/** CAT-9: a variant (SKU) of an item. NULL price/mrp = the item's. */
export interface VariantRow {
  catalogId: string;
  id: string;
  itemId: string;
  sku?: string;
  barcode?: string;
  barcodeFormat?: string;
  price?: string;
  mrp?: string;
  isAvailable?: boolean;
  sortOrder: number;
  /** Optimistic-concurrency version; loaded only by the writer. */
  version?: number;
}

/** CAT-9: a variant's value on one axis. */
export interface VariantValueRow {
  catalogId: string;
  variantId: string;
  axisKey: string;
  value: string;
}

export interface PosTabRow {
  businessId: string;
  id: string;
  catalogId: string;
  type: 'category' | 'group';
  referenceId: string;
  sortOrder: number;
}

export interface CodeRow {
  scopeKey: string;
  kind: 'sku' | 'barcode';
  code: string;
  catalogId: string;
  targetKind: 'item' | 'variant';
  targetId: string;
}

export interface OverrideRow {
  businessId: string;
  catalogId: string;
  targetKind: 'item' | 'option' | 'variant';
  targetId: string;
  price?: string;
  isAvailable?: boolean;
  hidden: boolean;
  sortOrder?: number;
}

/** Every row of one business's catalog(s), plus its head. */
export interface RowSet {
  head: CatalogHeadInfo;
  categories: CategoryRow[];
  items: ItemRow[];
  food: FoodRow[];
  service: ServiceRow[];
  serviceStaff: ServiceStaffRow[];
  serviceResources: ServiceResourceRow[];
  comboComponents: ComboRow[];
  optionGroups: OptionGroupRow[];
  options: OptionRow[];
  itemOptionGroups: ItemOptionGroupRow[];
  groups: GroupRow[];
  groupItems: GroupItemRow[];
  itemAxes: ItemAxisRow[];
  variants: VariantRow[];
  variantValues: VariantValueRow[];
  posTabs: PosTabRow[];
  codes: CodeRow[];
}

export const emptyRowSet = (head: CatalogHeadInfo): RowSet => ({
  head,
  categories: [],
  items: [],
  food: [],
  service: [],
  serviceStaff: [],
  serviceResources: [],
  comboComponents: [],
  optionGroups: [],
  options: [],
  itemOptionGroups: [],
  groups: [],
  groupItems: [],
  itemAxes: [],
  variants: [],
  variantValues: [],
  posTabs: [],
  codes: [],
});

// ── Explode ─────────────────────────────────────────────────────────────

export interface ExplodeContext {
  businessId: string;
  catalogId: string;
  /**
   * `catalog_codes.scope_key` of the rows (default `b:<businessId>`). CAT-8:
   * a brand catalog's is `f:<franchiseId>` (the stored value is derived from
   * the catalog's owner in SQL anyway).
   */
  scopeKey?: string;
  head: CatalogHeadInfo;
  /** `archived_at` of the placeholders created for dangling references. */
  now: string;
  /**
   * The business's member ids / resource ids. When given, an
   * `eligibleStaffIds` / `eligibleResourceIds` entry naming none of them
   * can't be stored (composite FK) and becomes a leftover.
   */
  knownStaffIds?: ReadonlySet<string>;
  knownResourceIds?: ReadonlySet<string>;
}

export interface Leftover {
  /** Where the value was in the blob, e.g. `items/<id>/ingredients`. */
  path: string;
  value: unknown;
  /** Which gate (or note) put it here. */
  reason: LeftoverReason;
}

export type LeftoverReason =
  | 'G1-duplicate-id'
  | 'G2-duplicate-option-id'
  | 'G4-duplicate-code'
  | 'G5-extra-head'
  | 'G6-unknown-key'
  | 'G6-superseded'
  | 'G7-unrepresentable'
  | 'dangling-reference';

/**
 * The dry-run gates (foundations plan §3.8 "CAT-2"). G5 (several head rows
 * per business) is a database fact; the backfill fills it in.
 */
export interface GateCounts {
  /** Duplicate item / category / library-group / quick-group / tab ids (later copies archived as leftovers). */
  g1DuplicateIds: number;
  /** Duplicate option ids within the menu (inline + library share one key space). Blocks the business. */
  g2DuplicateOptionIds: number;
  /** Items whose `categoryId` names no category (a hidden placeholder category keeps the id). */
  g3DanglingCategoryIds: number;
  /** Live barcodes / SKUs used by more than one item (later items lose it to leftovers). */
  g4DuplicateCodes: number;
  /** Extra `menu_items` rows of the business (filled by the backfill). */
  g5ExtraHeadRows: number;
  /** Unknown keys, plus superseded fields (`ingredients`), moved to leftovers. */
  g6UnknownKeys: number;
  /** Values that don't fit their column (money beyond numeric(14,4), non-integers, wrong types, sub-ms timestamps). */
  g7Unrepresentable: number;
}

/** Not gates, but reported: references the rows had to repair or drop. */
export interface ExplodeNotes {
  itemsWithoutCategoryId: number;
  /** Combo components / quick-group items naming no item: archived placeholder items keep them resolving. */
  placeholderItems: number;
  /** `modifierGroupIds` entries naming no library group (dropped to leftovers). */
  danglingModifierGroupIds: number;
  /** `eligibleStaffIds` / `eligibleResourceIds` naming no member / resource of the business (dropped). */
  danglingStaffOrResourceIds: number;
  /** Real categories that look like a hidden placeholder (empty name, inactive): they'd vanish from the wire. */
  placeholderLookalikes: number;
}

export interface ExplodeResult {
  rows: RowSet;
  leftovers: Leftover[];
  gates: GateCounts;
  notes: ExplodeNotes;
  /**
   * True when the business must not be written: G2 (the fallback key needs a
   * migration) or a real category that looks like a hidden placeholder. The
   * backfill also blocks any business whose rows fail the in-memory parity
   * check (`menuParity`).
   */
  blocked: boolean;
}

const ITEM_KEYS = new Set([
  'id',
  'name',
  'description',
  'translations',
  'price',
  'image',
  'imageCredit',
  'categoryId',
  'isAvailable',
  'isVegetarian',
  'isVegan',
  'isGlutenFree',
  'requiresKitchen',
  'isCombo',
  'comboComponents',
  'preparationTime',
  'sortOrder',
  'modifiers',
  'modifierGroupIds',
  'foodCost',
  'taxCode',
  'taxCategory',
  'customTaxRate',
  'barcode',
  'barcodeFormat',
  'mrp',
  'sku',
  'styleCode',
  'durationMinutes',
  'bufferBeforeMinutes',
  'bufferAfterMinutes',
  'eligibleStaffIds',
  'commissionType',
  'commissionValue',
  'requiresResource',
  'eligibleResourceIds',
  'variantAxes',
  'variants',
  'createdAt',
  'updatedAt',
]);
/** CAT-9: a variant on the wire (`items[].variants[]`). */
const VARIANT_KEYS = new Set([
  'id',
  'values',
  'sku',
  'barcode',
  'barcodeFormat',
  'price',
  'mrp',
  'isAvailable',
  'sortOrder',
]);
/** CAT-9: an axis on the wire (`items[].variantAxes[]`). */
const AXIS_KEYS = new Set(['key', 'label']);
/**
 * Wire-only concurrency tokens (CAT-3): `GET menu` (and so the JSON compat
 * copy) carries each row's `version`; it is not menu content, so explode
 * neither stores it nor treats it as an unknown key, and the parity
 * normaliser drops it.
 */
export const ROW_TOKEN_KEYS: ReadonlySet<string> = new Set(['version']);
/** Superseded by `recipes` (inventory-brief §6.3); no reader left. */
const ITEM_SUPERSEDED = new Set(['ingredients']);
const MODIFIER_KEYS = new Set([
  'sizes',
  'spiceLevels',
  'addOns',
  'preparation',
  'removals',
]);
const OPTION_KEYS = new Set([
  'id',
  'name',
  'price',
  'isDefault',
  'isAvailable',
  'sortOrder',
  'translations',
]);
const CATEGORY_KEYS = new Set([
  'id',
  'name',
  'description',
  'translations',
  'image',
  'sortOrder',
  'isActive',
  'requiresKitchen',
  'createdAt',
  'updatedAt',
]);
const LIBRARY_GROUP_KEYS = new Set([
  'id',
  'name',
  'translations',
  'required',
  'multiSelect',
  'minSelections',
  'maxSelections',
  'options',
  'sortOrder',
  'createdAt',
  'updatedAt',
]);
const QUICK_GROUP_KEYS = new Set([
  'id',
  'name',
  'description',
  'icon',
  'color',
  'itemIds',
  'sortOrder',
  'isActive',
  'createdAt',
  'updatedAt',
]);
const COMBO_KEYS = new Set(['menuItemId', 'name', 'quantity']);
const TAB_KEYS = new Set(['id', 'type', 'referenceId', 'sortOrder']);
const LAYOUT_KEYS = new Set(['tabs']);
const TOP_KEYS = new Set([
  'categories',
  'items',
  'modifierGroups',
  'groups',
  'posLayout',
]);

/** The known keys per entity (the normaliser strips the rest from the JSON side). */
export const KNOWN_KEYS = {
  item: ITEM_KEYS,
  modifiers: MODIFIER_KEYS,
  option: OPTION_KEYS,
  category: CATEGORY_KEYS,
  libraryGroup: LIBRARY_GROUP_KEYS,
  quickGroup: QUICK_GROUP_KEYS,
  combo: COMBO_KEYS,
  variant: VARIANT_KEYS,
  axis: AXIS_KEYS,
  tab: TAB_KEYS,
  layout: LAYOUT_KEYS,
  top: TOP_KEYS,
} as const;

const isObj = (v: unknown): v is Loose =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Integer column bounds (int4). */
const INT_MAX = 2_147_483_647;

/**
 * A JSON number (or numeric string, as `priceBookOf` accepts it) as a
 * canonical decimal string, or `undefined` when it doesn't fit
 * numeric(precision, scale).
 */
export function toDecimal(
  v: unknown,
  precision = 14,
  scale = 4,
): string | undefined {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.trim() !== '') n = Number(v);
  else return undefined;
  if (!Number.isFinite(n)) return undefined;
  if (Math.abs(n) >= 10 ** (precision - scale)) return undefined;
  const fixed = n.toFixed(scale);
  if (Number(fixed) !== n) return undefined; // more decimals than the column keeps
  return canonDecimal(fixed);
}

/** `"120.5000"` → `"120.5"`, `"-0.0000"` → `"0"`. */
export function canonDecimal(s: string): string {
  let t = s.trim();
  if (t.includes('.')) t = t.replace(/0+$/, '').replace(/\.$/, '');
  if (t === '-0' || t === '') t = '0';
  return t;
}

/** A UTC ISO instant with milliseconds, or undefined when unparseable / sub-millisecond. */
export function toTimestamp(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return undefined;
  // A fraction finer than the column's milliseconds would be truncated.
  const frac = /\.(\d+)/.exec(v.replace(/^[^T ]*/, ''));
  if (frac && frac[1].length > 3 && /[1-9]/.test(frac[1].slice(3))) {
    return undefined;
  }
  return new Date(ms).toISOString();
}

interface Ctx {
  leftovers: Leftover[];
  gates: GateCounts;
}

function leftover(
  c: Ctx,
  path: string,
  value: unknown,
  reason: LeftoverReason,
): void {
  c.leftovers.push({ path, value, reason });
  switch (reason) {
    case 'G1-duplicate-id':
      c.gates.g1DuplicateIds++;
      break;
    case 'G2-duplicate-option-id':
      c.gates.g2DuplicateOptionIds++;
      break;
    case 'G4-duplicate-code':
      c.gates.g4DuplicateCodes++;
      break;
    case 'G6-unknown-key':
    case 'G6-superseded':
      c.gates.g6UnknownKeys++;
      break;
    case 'G7-unrepresentable':
      c.gates.g7Unrepresentable++;
      break;
    default:
      break;
  }
}

/**
 * Typed field readers. Each returns `undefined` for an absent or null value
 * and, for a value that doesn't fit its column, records a G7 leftover and
 * returns `undefined` (the column's NULL / default is stored instead).
 */
function readers(c: Ctx, base: string, raw: Loose) {
  const bad = (key: string): undefined => {
    leftover(c, `${base}/${key}`, raw[key], 'G7-unrepresentable');
    return undefined;
  };
  const present = (key: string) => raw[key] !== undefined && raw[key] !== null;
  return {
    present,
    text(key: string): string | undefined {
      if (!present(key)) return undefined;
      return typeof raw[key] === 'string' ? raw[key] : bad(key);
    },
    bool(key: string): boolean | undefined {
      if (!present(key)) return undefined;
      return typeof raw[key] === 'boolean' ? raw[key] : bad(key);
    },
    int(key: string): number | undefined {
      if (!present(key)) return undefined;
      const v = raw[key];
      const n =
        typeof v === 'number'
          ? v
          : typeof v === 'string' && v.trim() !== ''
            ? Number(v)
            : NaN;
      return Number.isInteger(n) && Math.abs(n) <= INT_MAX ? n : bad(key);
    },
    decimal(key: string, precision = 14, scale = 4): string | undefined {
      if (!present(key)) return undefined;
      return toDecimal(raw[key], precision, scale) ?? bad(key);
    },
    json(key: string): unknown {
      return present(key) ? raw[key] : undefined;
    },
    timestamp(key: string): string {
      if (!present(key)) return ABSENT_TIMESTAMP;
      return toTimestamp(raw[key]) ?? bad(key) ?? ABSENT_TIMESTAMP;
    },
    strings(key: string): string[] | undefined {
      if (!present(key)) return undefined;
      const v = raw[key];
      if (!Array.isArray(v)) return bad(key);
      if (v.some((s) => typeof s !== 'string')) return bad(key);
      return [...(v as string[])];
    },
    unknownKeys(known: ReadonlySet<string>, superseded?: ReadonlySet<string>) {
      for (const key of Object.keys(raw)) {
        if (known.has(key) || ROW_TOKEN_KEYS.has(key)) continue;
        leftover(
          c,
          `${base}/${key}`,
          raw[key],
          superseded?.has(key) ? 'G6-superseded' : 'G6-unknown-key',
        );
      }
    },
  };
}

/**
 * `modifiers.removals` as the canonical `string[]`. An older editor stored
 * each removal as an option object (`{ id, name: 'No Onion', price: 0,
 * isDefault, sortOrder }`); its name is the removal, so a list of strings
 * and/or objects with a non-empty string `name` becomes the names, in
 * order. Anything else (not a list, an entry without a name) is
 * `undefined`, which the caller reports as G7.
 */
export function removalNames(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const e of v) {
    if (typeof e === 'string') out.push(e);
    else if (isObj(e) && typeof e.name === 'string' && e.name.trim() !== '')
      out.push(e.name);
    else return undefined;
  }
  return out;
}

/** `{a: undefined}` → `{}`: rows keep NULLs as absent keys. */
function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o)) {
    if ((o as Loose)[k] === undefined) delete (o as Loose)[k];
  }
  return o;
}

/** An entity id: a string, else the entity can't be stored (G7). */
function entityId(
  c: Ctx,
  path: string,
  raw: unknown,
): { raw: Loose; id: string } | undefined {
  if (!isObj(raw) || typeof raw.id !== 'string') {
    leftover(c, path, raw, 'G7-unrepresentable');
    return undefined;
  }
  return { raw, id: raw.id };
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Explode a menu blob into catalog rows. Pure: the same blob and context
 * give the same rows. Rules (and gates) per §3.8:
 * - G1 duplicate ids: the first copy (array order, as `find` and `getMenu`
 *   read) is kept, later copies go whole to leftovers.
 * - G2 duplicate option ids: counted; the result is `blocked` (the plan's
 *   fallback key `(catalog_id, group_id, id)` needs a migration).
 * - G3 dangling `categoryId`: a hidden placeholder category (empty name,
 *   inactive) with that id, so the item keeps its `categoryId` and the wire
 *   is unchanged.
 * - G4 duplicate barcode / SKU: the first live item keeps it.
 * - G6 unknown keys and superseded fields → leftovers.
 * - G7 values that don't fit their column → leftovers, NULL/default stored.
 */
export function explodeMenu(
  menuData: unknown,
  ctx: ExplodeContext,
): ExplodeResult {
  const c: Ctx = {
    leftovers: [],
    gates: {
      g1DuplicateIds: 0,
      g2DuplicateOptionIds: 0,
      g3DanglingCategoryIds: 0,
      g4DuplicateCodes: 0,
      g5ExtraHeadRows: 0,
      g6UnknownKeys: 0,
      g7Unrepresentable: 0,
    },
  };
  const notes: ExplodeNotes = {
    itemsWithoutCategoryId: 0,
    placeholderItems: 0,
    danglingModifierGroupIds: 0,
    danglingStaffOrResourceIds: 0,
    placeholderLookalikes: 0,
  };
  const rows = emptyRowSet({ ...ctx.head });
  const catalogId = ctx.catalogId;
  const businessId = ctx.businessId;

  if (menuData !== undefined && menuData !== null && !isObj(menuData)) {
    leftover(c, '', menuData, 'G7-unrepresentable');
  }
  const data: Loose = isObj(menuData) ? menuData : {};
  readers(c, '', data).unknownKeys(TOP_KEYS);

  // ── Categories ──
  const categoryIds = new Set<string>();
  list(data.categories).forEach((raw, k) => {
    const e = entityId(c, `categories[${k}]`, raw);
    if (!e) return;
    if (categoryIds.has(e.id)) {
      leftover(c, `categories[${k}]`, raw, 'G1-duplicate-id');
      return;
    }
    categoryIds.add(e.id);
    const r = readers(c, `categories/${e.id}`, e.raw);
    r.unknownKeys(CATEGORY_KEYS);
    const row = compact<CategoryRow>({
      catalogId,
      id: e.id,
      name: r.text('name') ?? '',
      description: r.text('description'),
      translations: r.json('translations'),
      image: r.text('image'),
      sortOrder: r.int('sortOrder') ?? 0,
      isActive: r.bool('isActive') ?? true,
      requiresKitchen: r.bool('requiresKitchen'),
      createdAt: r.timestamp('createdAt'),
      updatedAt: r.timestamp('updatedAt'),
    });
    if (isPlaceholderCategory(row)) notes.placeholderLookalikes++;
    rows.categories.push(row);
  });

  // ── Library modifier groups (before items, so attachments resolve) ──
  const optionIds = new Set<string>();
  const libraryGroupIds = new Set<string>();
  const groupIdsTaken = new Set<string>();
  const addOption = (path: string, raw: unknown, groupId: string): void => {
    const e = entityId(c, path, raw);
    if (!e) return;
    if (optionIds.has(e.id)) {
      leftover(c, path, raw, 'G2-duplicate-option-id');
      return;
    }
    optionIds.add(e.id);
    const r = readers(c, `${path.replace(/\[\d+\]$/, '')}/${e.id}`, e.raw);
    r.unknownKeys(OPTION_KEYS);
    rows.options.push(
      compact<OptionRow>({
        catalogId,
        id: e.id,
        groupId,
        name: r.text('name') ?? '',
        translations: r.json('translations'),
        price: r.decimal('price') ?? '0',
        isDefault: r.bool('isDefault'),
        isAvailable: r.bool('isAvailable'),
        sortOrder: r.int('sortOrder') ?? 0,
      }),
    );
  };

  list(data.modifierGroups).forEach((raw, k) => {
    const e = entityId(c, `modifierGroups[${k}]`, raw);
    if (!e) return;
    if (groupIdsTaken.has(e.id) || isInlineGroupId(e.id)) {
      leftover(c, `modifierGroups[${k}]`, raw, 'G1-duplicate-id');
      return;
    }
    groupIdsTaken.add(e.id);
    libraryGroupIds.add(e.id);
    const base = `modifierGroups/${e.id}`;
    const r = readers(c, base, e.raw);
    r.unknownKeys(LIBRARY_GROUP_KEYS);
    rows.optionGroups.push(
      compact<OptionGroupRow>({
        catalogId,
        id: e.id,
        name: r.text('name') ?? '',
        translations: r.json('translations'),
        required: r.bool('required') ?? false,
        multiSelect: r.bool('multiSelect') ?? false,
        minSelections: r.int('minSelections'),
        maxSelections: r.int('maxSelections'),
        sortOrder: r.int('sortOrder') ?? 0,
        createdAt: r.timestamp('createdAt'),
        updatedAt: r.timestamp('updatedAt'),
      }),
    );
    if (r.present('options') && !Array.isArray(e.raw.options)) {
      leftover(c, `${base}/options`, e.raw.options, 'G7-unrepresentable');
    }
    list(e.raw.options).forEach((o, j) =>
      addOption(`${base}/options[${j}]`, o, e.id),
    );
  });

  // ── Items ──
  const itemIds = new Set<string>();
  const variantIds = new Set<string>();
  const pendingLinks: Array<{
    itemId: string;
    base: string;
    groupIds?: unknown;
    combo?: unknown;
  }> = [];
  list(data.items).forEach((raw, k) => {
    const e = entityId(c, `items[${k}]`, raw);
    if (!e) return;
    if (itemIds.has(e.id)) {
      leftover(c, `items[${k}]`, raw, 'G1-duplicate-id');
      return;
    }
    itemIds.add(e.id);
    const id = e.id;
    const base = `items/${id}`;
    const r = readers(c, base, e.raw);
    r.unknownKeys(ITEM_KEYS, ITEM_SUPERSEDED);

    let categoryId = r.text('categoryId');
    if (categoryId === undefined) {
      categoryId = NO_CATEGORY_ID;
      notes.itemsWithoutCategoryId++;
    }
    const item = compact<ItemRow>({
      catalogId,
      id,
      categoryId,
      name: r.text('name') ?? '',
      description: r.text('description'),
      translations: r.json('translations'),
      image: r.text('image'),
      imageCredit: r.text('imageCredit'),
      price: r.decimal('price') ?? '0',
      mrp: r.decimal('mrp'),
      isAvailable: r.bool('isAvailable'),
      isCombo: r.bool('isCombo') ?? false,
      requiresKitchen: r.bool('requiresKitchen'),
      taxCode: r.text('taxCode'),
      taxCategory: r.text('taxCategory'),
      customTaxRate: r.decimal('customTaxRate', 6, 3),
      barcode: r.text('barcode'),
      barcodeFormat: r.text('barcodeFormat'),
      sku: r.text('sku'),
      styleCode: r.text('styleCode'),
      sortOrder: r.int('sortOrder') ?? 0,
      createdAt: r.timestamp('createdAt'),
      updatedAt: r.timestamp('updatedAt'),
    });
    rows.items.push(item);

    // modifiers: inline option lists + the food pack's text lists.
    let preparation: string[] | undefined;
    let removals: string[] | undefined;
    if (r.present('modifiers')) {
      if (!isObj(e.raw.modifiers)) {
        leftover(c, `${base}/modifiers`, e.raw.modifiers, 'G7-unrepresentable');
      } else {
        const mods = e.raw.modifiers;
        const mr = readers(c, `${base}/modifiers`, mods);
        mr.unknownKeys(MODIFIER_KEYS);
        INLINE_SLOTS.forEach((slot, s) => {
          if (!mr.present(slot)) return;
          if (!Array.isArray(mods[slot])) {
            leftover(
              c,
              `${base}/modifiers/${slot}`,
              mods[slot],
              'G7-unrepresentable',
            );
            return;
          }
          const gid = inlineGroupId(id, slot);
          if (groupIdsTaken.has(gid)) {
            leftover(
              c,
              `${base}/modifiers/${slot}`,
              mods[slot],
              'G1-duplicate-id',
            );
            return;
          }
          groupIdsTaken.add(gid);
          rows.optionGroups.push({
            catalogId,
            id: gid,
            ownerItemId: id,
            legacySlot: slot,
            name: slot,
            required: false,
            multiSelect: false,
            sortOrder: s,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          });
          (mods[slot] as unknown[]).forEach((o, j) =>
            addOption(`${base}/modifiers/${slot}[${j}]`, o, gid),
          );
        });
        preparation = mr.strings('preparation');
        // Legacy editors stored removals as option objects ({ id, name,
        // price: 0, … }); the list is their names (`removalNames`).
        removals = removalNames(mods.removals) ?? mr.strings('removals');
      }
    }

    const food = compact<FoodRow>({
      catalogId,
      itemId: id,
      isVegetarian: r.bool('isVegetarian'),
      isVegan: r.bool('isVegan'),
      isGlutenFree: r.bool('isGlutenFree'),
      preparationTime: r.int('preparationTime'),
      foodCost: r.decimal('foodCost'),
      preparation,
      removals,
    });
    if (Object.keys(food).length > 2) rows.food.push(food);

    const service = compact<ServiceRow>({
      catalogId,
      itemId: id,
      durationMinutes: r.int('durationMinutes'),
      bufferBeforeMinutes: r.int('bufferBeforeMinutes'),
      bufferAfterMinutes: r.int('bufferAfterMinutes'),
      requiresResource: r.bool('requiresResource'),
      commissionType: r.text('commissionType'),
      commissionValue: r.decimal('commissionValue'),
    });
    if (Object.keys(service).length > 2) rows.service.push(service);

    const staff = r.strings('eligibleStaffIds') ?? [];
    const seenStaff = new Set<string>();
    staff.forEach((uid) => {
      if (seenStaff.has(uid)) return; // a set on the wire's readers
      seenStaff.add(uid);
      if (ctx.knownStaffIds && !ctx.knownStaffIds.has(uid)) {
        notes.danglingStaffOrResourceIds++;
        leftover(c, `${base}/eligibleStaffIds`, uid, 'dangling-reference');
        return;
      }
      rows.serviceStaff.push({
        businessId,
        catalogId,
        itemId: id,
        businessUserId: uid,
      });
    });
    const resources = r.strings('eligibleResourceIds') ?? [];
    const seenRes = new Set<string>();
    resources.forEach((rid) => {
      if (seenRes.has(rid)) return;
      seenRes.add(rid);
      if (ctx.knownResourceIds && !ctx.knownResourceIds.has(rid)) {
        notes.danglingStaffOrResourceIds++;
        leftover(c, `${base}/eligibleResourceIds`, rid, 'dangling-reference');
        return;
      }
      rows.serviceResources.push({
        businessId,
        catalogId,
        itemId: id,
        resourceId: rid,
      });
    });

    explodeVariants(c, rows, catalogId, id, base, e.raw, variantIds);

    pendingLinks.push({
      itemId: id,
      base,
      groupIds: r.present('modifierGroupIds')
        ? e.raw.modifierGroupIds
        : undefined,
      combo: r.present('comboComponents') ? e.raw.comboComponents : undefined,
    });
  });

  // Archived placeholder items keep dangling item references resolving to
  // "not found" exactly as today (a combo with a deleted component stays
  // unsellable; a quick group keeps the id).
  const placeholderItem = (id: string, name: string) => {
    if (itemIds.has(id)) return;
    itemIds.add(id);
    notes.placeholderItems++;
    rows.items.push({
      catalogId,
      id,
      categoryId: NO_CATEGORY_ID,
      name,
      price: '0',
      isCombo: false,
      sortOrder: 0,
      archivedAt: ctx.now,
      createdAt: ABSENT_TIMESTAMP,
      updatedAt: ABSENT_TIMESTAMP,
    });
  };

  for (const link of pendingLinks) {
    if (link.groupIds !== undefined) {
      if (!Array.isArray(link.groupIds)) {
        leftover(
          c,
          `${link.base}/modifierGroupIds`,
          link.groupIds,
          'G7-unrepresentable',
        );
      } else {
        const seen = new Set<string>();
        link.groupIds.forEach((gid) => {
          if (typeof gid !== 'string') {
            leftover(
              c,
              `${link.base}/modifierGroupIds`,
              gid,
              'G7-unrepresentable',
            );
          } else if (!libraryGroupIds.has(gid)) {
            notes.danglingModifierGroupIds++;
            leftover(
              c,
              `${link.base}/modifierGroupIds`,
              gid,
              'dangling-reference',
            );
          } else if (seen.has(gid)) {
            leftover(
              c,
              `${link.base}/modifierGroupIds`,
              gid,
              'G1-duplicate-id',
            );
          } else {
            seen.add(gid);
            rows.itemOptionGroups.push({
              catalogId,
              itemId: link.itemId,
              groupId: gid,
              position: seen.size - 1,
            });
          }
        });
      }
    }
    if (link.combo !== undefined) {
      if (!Array.isArray(link.combo)) {
        leftover(
          c,
          `${link.base}/comboComponents`,
          link.combo,
          'G7-unrepresentable',
        );
      } else {
        let position = 0;
        link.combo.forEach((raw, j) => {
          const path = `${link.base}/comboComponents[${j}]`;
          if (!isObj(raw) || typeof raw.menuItemId !== 'string') {
            leftover(c, path, raw, 'G7-unrepresentable');
            return;
          }
          const r = readers(c, path, raw);
          r.unknownKeys(COMBO_KEYS);
          const name = r.text('name') ?? '';
          placeholderItem(raw.menuItemId, name);
          rows.comboComponents.push({
            catalogId,
            comboItemId: link.itemId,
            position: position++,
            componentItemId: raw.menuItemId,
            quantity: r.decimal('quantity', 12, 3) ?? '1',
            name,
          });
        });
      }
    }
  }

  // ── Quick groups (MenuGroup) ──
  const quickIds = new Set<string>();
  list(data.groups).forEach((raw, k) => {
    const e = entityId(c, `groups[${k}]`, raw);
    if (!e) return;
    if (quickIds.has(e.id)) {
      leftover(c, `groups[${k}]`, raw, 'G1-duplicate-id');
      return;
    }
    quickIds.add(e.id);
    const base = `groups/${e.id}`;
    const r = readers(c, base, e.raw);
    r.unknownKeys(QUICK_GROUP_KEYS);
    rows.groups.push(
      compact<GroupRow>({
        catalogId,
        id: e.id,
        name: r.text('name') ?? '',
        description: r.text('description'),
        icon: r.text('icon'),
        color: r.text('color'),
        sortOrder: r.int('sortOrder') ?? 0,
        isActive: r.bool('isActive') ?? true,
        createdAt: r.timestamp('createdAt'),
        updatedAt: r.timestamp('updatedAt'),
      }),
    );
    const ids = r.strings('itemIds') ?? [];
    const seen = new Set<string>();
    ids.forEach((itemId) => {
      if (seen.has(itemId)) {
        leftover(c, `${base}/itemIds`, itemId, 'G1-duplicate-id');
        return;
      }
      seen.add(itemId);
      placeholderItem(itemId, '');
      rows.groupItems.push({
        catalogId,
        groupId: e.id,
        itemId,
        position: seen.size - 1,
      });
    });
  });

  // ── POS layout ──
  if (data.posLayout !== undefined && data.posLayout !== null) {
    if (!isObj(data.posLayout)) {
      leftover(c, 'posLayout', data.posLayout, 'G7-unrepresentable');
    } else {
      const lr = readers(c, 'posLayout', data.posLayout);
      lr.unknownKeys(LAYOUT_KEYS);
      if (lr.present('tabs') && !Array.isArray(data.posLayout.tabs)) {
        leftover(
          c,
          'posLayout/tabs',
          data.posLayout.tabs,
          'G7-unrepresentable',
        );
      }
      const tabIds = new Set<string>();
      list(data.posLayout.tabs).forEach((raw, k) => {
        const e = entityId(c, `posLayout/tabs[${k}]`, raw);
        if (!e) return;
        if (tabIds.has(e.id)) {
          leftover(c, `posLayout/tabs[${k}]`, raw, 'G1-duplicate-id');
          return;
        }
        const type = e.raw.type;
        if (
          (type !== 'category' && type !== 'group') ||
          typeof e.raw.referenceId !== 'string'
        ) {
          leftover(c, `posLayout/tabs[${k}]`, raw, 'G7-unrepresentable');
          return;
        }
        tabIds.add(e.id);
        const r = readers(c, `posLayout/tabs/${e.id}`, e.raw);
        r.unknownKeys(TAB_KEYS);
        rows.posTabs.push({
          businessId,
          id: e.id,
          catalogId,
          type,
          referenceId: e.raw.referenceId,
          sortOrder: r.int('sortOrder') ?? 0,
        });
      });
    }
  }

  // ── G3: placeholder categories for dangling references ──
  // Counted per live item whose categoryId names no category of the JSON.
  const realCategoryIds = new Set(categoryIds);
  for (const item of rows.items) {
    if (
      !item.archivedAt &&
      item.categoryId !== NO_CATEGORY_ID &&
      !realCategoryIds.has(item.categoryId)
    ) {
      c.gates.g3DanglingCategoryIds++;
    }
    if (categoryIds.has(item.categoryId)) continue;
    categoryIds.add(item.categoryId);
    rows.categories.push(placeholderCategory(catalogId, item.categoryId));
  }

  // ── G4: codes (barcode / SKU), unique among live items ──
  const scopeKey = ctx.scopeKey ?? `b:${businessId}`;
  for (const kind of ['barcode', 'sku'] as const) {
    const owner = new Map<string, string>();
    for (const item of rows.items) {
      const code = item[kind];
      if (item.archivedAt || code === undefined) continue;
      if (owner.has(code)) {
        leftover(c, `items/${item.id}/${kind}`, code, 'G4-duplicate-code');
        delete item[kind];
        continue;
      }
      owner.set(code, item.id);
      rows.codes.push({
        scopeKey,
        kind,
        code,
        catalogId,
        targetKind: 'item',
        targetId: item.id,
      });
    }
    // CAT-9: a variant's code is unique among items and variants alike.
    for (const v of rows.variants) {
      const code = v[kind];
      if (code === undefined) continue;
      if (owner.has(code)) {
        leftover(
          c,
          `items/${v.itemId}/variants/${v.id}/${kind}`,
          code,
          'G4-duplicate-code',
        );
        delete v[kind];
        continue;
      }
      owner.set(code, v.id);
      rows.codes.push({
        scopeKey,
        kind,
        code,
        catalogId,
        targetKind: 'variant',
        targetId: v.id,
      });
    }
  }

  return {
    rows,
    leftovers: c.leftovers,
    gates: c.gates,
    notes,
    blocked:
      c.gates.g2DuplicateOptionIds > 0 || notes.placeholderLookalikes > 0,
  };
}

/**
 * CAT-9: an item's `variantAxes` and `variants` → axis, variant and value
 * rows. Axis keys are unique per item (later copies are G1 leftovers); a
 * variant id is unique per catalog (G1); a value on an axis the item doesn't
 * list is dropped (dangling). Shape rules beyond storability (one value per
 * axis, distinct combinations) are the menu service's, not this.
 */
function explodeVariants(
  c: Ctx,
  rows: RowSet,
  catalogId: string,
  itemId: string,
  base: string,
  raw: Loose,
  variantIds: Set<string>,
): void {
  const axisKeys = new Set<string>();
  if (raw.variantAxes !== undefined && raw.variantAxes !== null) {
    if (!Array.isArray(raw.variantAxes)) {
      leftover(c, `${base}/variantAxes`, raw.variantAxes, 'G7-unrepresentable');
    } else {
      raw.variantAxes.forEach((a, k) => {
        const path = `${base}/variantAxes[${k}]`;
        if (!isObj(a) || typeof a.key !== 'string' || a.key === '') {
          leftover(c, path, a, 'G7-unrepresentable');
          return;
        }
        if (axisKeys.has(a.key)) {
          leftover(c, path, a, 'G1-duplicate-id');
          return;
        }
        const r = readers(c, path, a);
        r.unknownKeys(AXIS_KEYS);
        axisKeys.add(a.key);
        rows.itemAxes.push({
          catalogId,
          itemId,
          key: a.key,
          label: r.text('label') ?? a.key,
          position: axisKeys.size - 1,
        });
      });
    }
  }
  if (raw.variants === undefined || raw.variants === null) return;
  if (!Array.isArray(raw.variants)) {
    leftover(c, `${base}/variants`, raw.variants, 'G7-unrepresentable');
    return;
  }
  raw.variants.forEach((v, k) => {
    const e = entityId(c, `${base}/variants[${k}]`, v);
    if (!e) return;
    if (variantIds.has(e.id)) {
      leftover(c, `${base}/variants[${k}]`, v, 'G1-duplicate-id');
      return;
    }
    variantIds.add(e.id);
    const path = `${base}/variants/${e.id}`;
    const r = readers(c, path, e.raw);
    r.unknownKeys(VARIANT_KEYS);
    rows.variants.push(
      compact<VariantRow>({
        catalogId,
        id: e.id,
        itemId,
        sku: r.text('sku'),
        barcode: r.text('barcode'),
        barcodeFormat: r.text('barcodeFormat'),
        price: r.decimal('price'),
        mrp: r.decimal('mrp'),
        isAvailable: r.bool('isAvailable'),
        sortOrder: r.int('sortOrder') ?? 0,
      }),
    );
    if (!r.present('values')) return;
    if (!isObj(e.raw.values)) {
      leftover(c, `${path}/values`, e.raw.values, 'G7-unrepresentable');
      return;
    }
    for (const [axisKey, value] of Object.entries(e.raw.values)) {
      if (value === null || value === undefined) continue;
      if (typeof value !== 'string') {
        leftover(c, `${path}/values/${axisKey}`, value, 'G7-unrepresentable');
      } else if (!axisKeys.has(axisKey)) {
        leftover(c, `${path}/values/${axisKey}`, value, 'dangling-reference');
      } else {
        rows.variantValues.push({
          catalogId,
          variantId: e.id,
          axisKey,
          value,
        });
      }
    }
  });
}

/** The hidden category that keeps a dangling `categoryId` storable. */
export function placeholderCategory(
  catalogId: string,
  id: string,
): CategoryRow {
  return {
    catalogId,
    id,
    name: '',
    sortOrder: 0,
    isActive: false,
    createdAt: ABSENT_TIMESTAMP,
    updatedAt: ABSENT_TIMESTAMP,
  };
}

/** A category row that is a backfill placeholder: never on the wire. */
export function isPlaceholderCategory(c: CategoryRow): boolean {
  return (
    c.name === '' &&
    c.isActive === false &&
    c.description === undefined &&
    c.image === undefined &&
    c.translations === undefined &&
    c.requiresKitchen === undefined &&
    c.sortOrder === 0 &&
    c.createdAt === ABSENT_TIMESTAMP &&
    c.updatedAt === ABSENT_TIMESTAMP
  );
}

// ── Effective catalog (LOC-1) ───────────────────────────────────────────

/** Wire ids a local and a brand catalog both use, per kind (LOC-1). */
export interface CatalogIdCollisions {
  items: string[];
  categories: string[];
  modifierGroups: string[];
  groups: string[];
}

type CollisionRows = Pick<
  RowSet,
  'items' | 'categories' | 'optionGroups' | 'groups'
>;

const wireCategoryId = (id: string) => id !== NO_CATEGORY_ID;

/**
 * The wire ids (items, categories, library option groups, quick groups) the
 * `local` rows and the `other` rows both use. Ids are unique only per
 * catalog and the wire (`MenuResponse`) carries no catalog, so a local and a
 * brand row sharing an id would be ambiguous to every client and to pricing.
 * Writers refuse to create one (`CATALOG_ID_COLLISION`); reads resolve any
 * that exist with `effectiveRowSet` (local wins).
 */
export function catalogIdCollisions(
  local: CollisionRows,
  other: CollisionRows,
): CatalogIdCollisions {
  const both = (a: string[], b: string[]) => {
    const set = new Set(a);
    return [...new Set(b.filter((id) => set.has(id)))].sort();
  };
  const lib = (gs: readonly OptionGroupRow[]) =>
    gs.filter((g) => g.ownerItemId === undefined).map((g) => g.id);
  return {
    items: both(
      local.items.map((i) => i.id),
      other.items.map((i) => i.id),
    ),
    categories: both(
      local.categories.map((c) => c.id).filter(wireCategoryId),
      other.categories.map((c) => c.id).filter(wireCategoryId),
    ),
    modifierGroups: both(lib(local.optionGroups), lib(other.optionGroups)),
    groups: both(
      local.groups.map((g) => g.id),
      other.groups.map((g) => g.id),
    ),
  };
}

export const hasCatalogIdCollisions = (c: CatalogIdCollisions): boolean =>
  c.items.length +
    c.categories.length +
    c.modifierGroups.length +
    c.groups.length >
  0;

type RowLists = Record<Exclude<keyof RowSet, 'head'>, unknown[]>;

/** An item's barcode / SKU as `b:<code>` / `s:<code>` keys. */
export const codesOf = (i: Pick<ItemRow, 'barcode' | 'sku'>): string[] => [
  ...(i.barcode ? [`b:${i.barcode}`] : []),
  ...(i.sku ? [`s:${i.sku}`] : []),
];

/** The barcode / SKU keys of the live (not archived) items. */
export const liveCodes = (items: readonly ItemRow[]): Set<string> =>
  new Set(items.filter((i) => i.archivedAt === undefined).flatMap(codesOf));

/** CAT-9: the barcode / SKU keys of these variants. */
export const variantCodes = (
  variants: readonly Pick<VariantRow, 'barcode' | 'sku'>[],
): Set<string> => new Set(variants.flatMap(codesOf));

const rowListKeys = (r: RowSet) =>
  (Object.keys(r) as Array<keyof RowSet>).filter(
    (k): k is keyof RowLists => k !== 'head',
  );

/** The rows whose catalog passes `keep`. */
function rowsWhere(rows: RowSet, keep: (catalogId: string) => boolean): RowSet {
  const out = emptyRowSet(rows.head);
  for (const key of rowListKeys(out)) {
    (out as unknown as RowLists)[key] = (
      rows[key] as Array<{ catalogId: string }>
    ).filter((r) => keep(r.catalogId));
  }
  return out;
}

/** Two row sets as one (`a`'s head). */
export function mergeRowSets(a: RowSet, b: RowSet): RowSet {
  const out = emptyRowSet(a.head);
  for (const key of rowListKeys(out)) {
    (out as unknown as RowLists)[key] = [
      ...(a[key] as unknown[]),
      ...(b[key] as unknown[]),
    ];
  }
  return out;
}

/**
 * LOC-1: a business's effective rows (its own catalog `localCatalogId` ∪ the
 * brand catalog of its franchise) with every local-vs-brand id collision
 * resolved deterministically: **the local row wins**. A brand category,
 * library option group or quick group whose id a local one uses is dropped,
 * and so is every brand item that would resolve to local rows on the wire:
 * its own id is a local item's, its category or an attached group was
 * dropped, a combo component names a local item's id, or (live) it carries
 * a barcode or SKU a live local item carries (a scan would otherwise find
 * two items at two prices). Quick-group entries naming a dropped item go
 * too.
 *
 * Rows of one catalog only (every single-outlet business) come back as the
 * same object, so their reads are byte-identical to before LOC-1.
 */
export function effectiveRowSet(
  rows: RowSet,
  localCatalogId: string | undefined,
): RowSet {
  if (localCatalogId === undefined) return rows;
  const isLocal = (c: string) => c === localCatalogId;
  const foreign = (list: ReadonlyArray<{ catalogId: string }>) =>
    list.some((r) => !isLocal(r.catalogId));
  if (
    !foreign(rows.items) &&
    !foreign(rows.categories) &&
    !foreign(rows.optionGroups) &&
    !foreign(rows.groups)
  ) {
    return rows;
  }
  const local = rowsWhere(rows, isLocal);
  const brand = rowsWhere(rows, (c) => !isLocal(c));
  const hit = catalogIdCollisions(local, brand);
  // CAT-9: a code is an item's or a variant's; a brand item whose own code
  // or a variant's code a local item or variant carries is dropped.
  const localCodes = new Set([
    ...liveCodes(local.items),
    ...variantCodes(local.variants),
  ]);
  const brandVariantCodes = groupBy(brand.variants, (v) =>
    rowKey(v.catalogId, v.itemId),
  );
  const codeHit = (i: ItemRow) =>
    i.archivedAt === undefined &&
    [
      ...codesOf(i),
      ...(brandVariantCodes.get(rowKey(i.catalogId, i.id)) ?? []).flatMap(
        codesOf,
      ),
    ].some((c) => localCodes.has(c));
  const localItems = new Set(local.items.map((i) => i.id));
  // A brand combo with a component a local id names. In a full read the
  // component's brand row collides too (`hit`); a narrowed read (RX-17
  // delta) may hold the combo and the local twin without that brand row.
  const comboHit = brand.comboComponents.some((c) =>
    localItems.has(c.componentItemId),
  );
  if (!hasCatalogIdCollisions(hit) && !brand.items.some(codeHit) && !comboHit)
    return rows;

  const droppedCategories = new Set(hit.categories);
  const droppedGroups = new Set(hit.modifierGroups);
  const droppedQuick = new Set(hit.groups);
  const attached = groupBy(brand.itemOptionGroups, (a) =>
    rowKey(a.catalogId, a.itemId),
  );
  const components = groupBy(brand.comboComponents, (c) =>
    rowKey(c.catalogId, c.comboItemId),
  );
  const droppedItems = new Set<string>();
  for (const i of brand.items) {
    const key = rowKey(i.catalogId, i.id);
    if (
      localItems.has(i.id) ||
      codeHit(i) ||
      droppedCategories.has(i.categoryId) ||
      (attached.get(key) ?? []).some((a) => droppedGroups.has(a.groupId)) ||
      (components.get(key) ?? []).some((c) => localItems.has(c.componentItemId))
    ) {
      droppedItems.add(key);
    }
  }
  const itemGone = (catalogId: string, itemId: string) =>
    droppedItems.has(rowKey(catalogId, itemId));
  const droppedGroupKeys = new Set<string>();
  for (const g of brand.optionGroups) {
    if (
      g.ownerItemId === undefined
        ? droppedGroups.has(g.id)
        : itemGone(g.catalogId, g.ownerItemId)
    ) {
      droppedGroupKeys.add(rowKey(g.catalogId, g.id));
    }
  }
  const groupGone = (catalogId: string, groupId: string) =>
    droppedGroupKeys.has(rowKey(catalogId, groupId));
  const keptVariants = new Set(
    brand.variants
      .filter((v) => !itemGone(v.catalogId, v.itemId))
      .map((v) => rowKey(v.catalogId, v.id)),
  );
  const kept: RowSet = {
    head: rows.head,
    categories: brand.categories.filter((c) => !droppedCategories.has(c.id)),
    items: brand.items.filter((i) => !itemGone(i.catalogId, i.id)),
    food: brand.food.filter((r) => !itemGone(r.catalogId, r.itemId)),
    service: brand.service.filter((r) => !itemGone(r.catalogId, r.itemId)),
    serviceStaff: brand.serviceStaff.filter(
      (r) => !itemGone(r.catalogId, r.itemId),
    ),
    serviceResources: brand.serviceResources.filter(
      (r) => !itemGone(r.catalogId, r.itemId),
    ),
    comboComponents: brand.comboComponents.filter(
      (r) => !itemGone(r.catalogId, r.comboItemId),
    ),
    optionGroups: brand.optionGroups.filter(
      (g) => !groupGone(g.catalogId, g.id),
    ),
    options: brand.options.filter((o) => !groupGone(o.catalogId, o.groupId)),
    itemOptionGroups: brand.itemOptionGroups.filter(
      (a) =>
        !itemGone(a.catalogId, a.itemId) && !groupGone(a.catalogId, a.groupId),
    ),
    groups: brand.groups.filter((g) => !droppedQuick.has(g.id)),
    groupItems: brand.groupItems.filter(
      (g) => !droppedQuick.has(g.groupId) && !itemGone(g.catalogId, g.itemId),
    ),
    itemAxes: brand.itemAxes.filter((a) => !itemGone(a.catalogId, a.itemId)),
    variants: brand.variants.filter((v) => !itemGone(v.catalogId, v.itemId)),
    variantValues: brand.variantValues.filter((x) =>
      keptVariants.has(rowKey(x.catalogId, x.variantId)),
    ),
    posTabs: brand.posTabs,
    codes: brand.codes,
  };
  return mergeRowSets(local, kept);
}

// ── Assemble ────────────────────────────────────────────────────────────

const ts = (v: string): string | undefined =>
  v === ABSENT_TIMESTAMP ? undefined : v;
const money = (v: string): number => Number(v);

function byKeys<T>(...keys: Array<(r: T) => number | string>) {
  return (a: T, b: T): number => {
    for (const key of keys) {
      const x = key(a);
      const y = key(b);
      if (x < y) return -1;
      if (x > y) return 1;
    }
    return 0;
  };
}

function groupBy<T, K>(rows: readonly T[], key: (r: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = out.get(k);
    if (list) list.push(r);
    else out.set(k, [r]);
  }
  return out;
}

const rowKey = (catalogId: string, id: string) => `${catalogId}\u0000${id}`;

function wireOption(o: OptionRow, override?: OverrideRow): MenuItemModifier {
  return compact({
    id: o.id,
    name: o.name,
    price: money(override?.price ?? o.price),
    isDefault: o.isDefault,
    isAvailable: override?.isAvailable ?? o.isAvailable,
    sortOrder: override?.sortOrder ?? o.sortOrder,
    translations: o.translations,
  });
}

/** CAT-9: a variant on the wire (`items[].variants[]`). */
export interface WireVariant {
  id: string;
  values: Record<string, string>;
  sku?: string;
  barcode?: string;
  barcodeFormat?: string;
  /** Absent = the item's price. */
  price?: number;
  /** Absent = the item's MRP. */
  mrp?: number;
  isAvailable?: boolean;
  sortOrder: number;
  version?: number;
}

function wireVariant(
  v: VariantRow,
  values: ReadonlyMap<string, VariantValueRow[]>,
  override?: OverrideRow,
): WireVariant {
  const price = override?.price ?? v.price;
  return compact({
    id: v.id,
    values: Object.fromEntries(
      (values.get(rowKey(v.catalogId, v.id)) ?? [])
        .map((x) => [x.axisKey, x.value] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    sku: v.sku,
    barcode: v.barcode,
    barcodeFormat: v.barcodeFormat,
    price: price !== undefined ? money(price) : undefined,
    mrp: v.mrp !== undefined ? money(v.mrp) : undefined,
    isAvailable: override?.isAvailable ?? v.isAvailable,
    sortOrder: override?.sortOrder ?? v.sortOrder,
    version: v.version,
  });
}

/**
 * Assemble the `GET …/menu` response from rows (§3.6). `overrides` are the
 * outlet's (price, availability, hidden, sort order) for items and options,
 * applied as `COALESCE(override, row)`; a hidden target is absent, exactly as
 * if it didn't exist (pricing refuses it). A single-outlet business has none.
 * `localCatalogId` (LOC-1) names the business's own catalog when `rows` also
 * hold its brand catalog's (the effective catalog, `effectiveRowSet`).
 *
 * Array order: categories, library groups' options, inline options and POS
 * tabs by `sortOrder` (ties by creation, then id); items, library groups and
 * quick groups by creation time (the order the JSON appends them), then
 * `sortOrder`, then id. Every client sorts by `sortOrder` itself (POS by
 * category, sortOrder, name); the parity tool reports raw-order drift.
 */
export function assembleMenu(
  rows: RowSet,
  overrides: readonly OverrideRow[] = [],
  opts: { localCatalogId?: string } = {},
): MenuResponse {
  // LOC-1: own ∪ brand rows, local-vs-brand id collisions resolved (local
  // wins). A one-catalog row set is passed through untouched.
  rows = effectiveRowSet(rows, opts.localCatalogId);
  const ov = new Map<string, OverrideRow>();
  for (const o of overrides) {
    ov.set(`${o.targetKind}\u0000${rowKey(o.catalogId, o.targetId)}`, o);
  }
  const itemOv = (r: { catalogId: string; id: string }) =>
    ov.get(`item\u0000${rowKey(r.catalogId, r.id)}`);
  const optionOv = (r: { catalogId: string; id: string }) =>
    ov.get(`option\u0000${rowKey(r.catalogId, r.id)}`);
  const variantOv = (r: { catalogId: string; id: string }) =>
    ov.get(`variant\u0000${rowKey(r.catalogId, r.id)}`);

  // CAT-9: axes, variants (overrides applied, hidden ones absent) and values.
  const axesByItem = groupBy(rows.itemAxes, (a) =>
    rowKey(a.catalogId, a.itemId),
  );
  const variantsByItem = groupBy(rows.variants, (v) =>
    rowKey(v.catalogId, v.itemId),
  );
  const valuesByVariant = groupBy(rows.variantValues, (x) =>
    rowKey(x.catalogId, x.variantId),
  );
  const wireVariantsOf = (key: string): WireVariant[] | undefined => {
    const list = variantsByItem.get(key);
    if (!list?.length) return undefined;
    return list
      .filter((v) => !variantOv(v)?.hidden)
      .map((v) => wireVariant(v, valuesByVariant, variantOv(v)))
      .sort(
        byKeys(
          (v) => v.sortOrder,
          (v) => v.id,
        ),
      );
  };

  const optionsByGroup = groupBy(rows.options, (o) =>
    rowKey(o.catalogId, o.groupId),
  );
  const optionsOf = (catalogId: string, groupId: string): MenuItemModifier[] =>
    (optionsByGroup.get(rowKey(catalogId, groupId)) ?? [])
      .filter((o) => !optionOv(o)?.hidden)
      .map((o) => wireOption(o, optionOv(o)))
      .sort(
        byKeys(
          (o) => o.sortOrder,
          (o) => o.id,
        ),
      );

  const food = new Map(
    rows.food.map((f) => [rowKey(f.catalogId, f.itemId), f]),
  );
  const service = new Map(
    rows.service.map((s) => [rowKey(s.catalogId, s.itemId), s]),
  );
  const staff = groupBy(rows.serviceStaff, (s) =>
    rowKey(s.catalogId, s.itemId),
  );
  const resources = groupBy(rows.serviceResources, (s) =>
    rowKey(s.catalogId, s.itemId),
  );
  const combos = groupBy(rows.comboComponents, (cc) =>
    rowKey(cc.catalogId, cc.comboItemId),
  );
  const attached = groupBy(rows.itemOptionGroups, (a) =>
    rowKey(a.catalogId, a.itemId),
  );
  const inline = groupBy(
    rows.optionGroups.filter((g) => g.ownerItemId !== undefined),
    (g) => rowKey(g.catalogId, g.ownerItemId),
  );
  const groupItems = groupBy(rows.groupItems, (g) =>
    rowKey(g.catalogId, g.groupId),
  );

  const categories: MenuCategory[] = rows.categories
    .filter((cat) => !isPlaceholderCategory(cat))
    .sort(
      byKeys(
        (cat) => cat.sortOrder,
        (cat) => cat.createdAt,
        (cat) => cat.id,
      ),
    )
    .map(
      (cat) =>
        compact({
          id: cat.id,
          name: cat.name,
          description: cat.description,
          translations: cat.translations,
          image: cat.image,
          sortOrder: cat.sortOrder,
          isActive: cat.isActive,
          requiresKitchen: cat.requiresKitchen,
          createdAt: ts(cat.createdAt),
          updatedAt: ts(cat.updatedAt),
          version: cat.version,
        }) as MenuCategory,
    );

  const items: MenuItem[] = rows.items
    .filter((i) => i.archivedAt === undefined && !itemOv(i)?.hidden)
    // CAT-9: an item whose every variant is hidden here is hidden too: it
    // must never come back as a plain item sold at the item price.
    .filter((i) => wireVariantsOf(rowKey(i.catalogId, i.id))?.length !== 0)
    .sort(
      byKeys(
        (i) => i.createdAt,
        (i) => i.sortOrder,
        (i) => i.id,
      ),
    )
    .map((i) => {
      const key = rowKey(i.catalogId, i.id);
      const o = itemOv(i);
      const f = food.get(key);
      const s = service.get(key);
      const modifiers: Loose = {};
      for (const g of (inline.get(key) ?? []).sort(
        byKeys((g) => g.sortOrder),
      )) {
        if (g.legacySlot)
          modifiers[g.legacySlot] = optionsOf(g.catalogId, g.id);
      }
      if (f?.preparation !== undefined)
        modifiers.preparation = [...f.preparation];
      if (f?.removals !== undefined) modifiers.removals = [...f.removals];
      const combo = (combos.get(key) ?? []).sort(byKeys((cc) => cc.position));
      const groupIds = (attached.get(key) ?? []).sort(
        byKeys((a) => a.position),
      );
      const variants = wireVariantsOf(key);
      const axes = (axesByItem.get(key) ?? []).sort(byKeys((a) => a.position));
      const staffIds = (staff.get(key) ?? []).map((x) => x.businessUserId);
      const resourceIds = (resources.get(key) ?? []).map((x) => x.resourceId);
      return compact({
        id: i.id,
        name: i.name,
        description: i.description,
        translations: i.translations,
        price: money(o?.price ?? i.price),
        image: i.image,
        imageCredit: i.imageCredit,
        categoryId: i.categoryId === NO_CATEGORY_ID ? undefined : i.categoryId,
        isAvailable: o?.isAvailable ?? i.isAvailable,
        isVegetarian: f?.isVegetarian,
        isVegan: f?.isVegan,
        isGlutenFree: f?.isGlutenFree,
        requiresKitchen: i.requiresKitchen,
        isCombo: i.isCombo ? true : undefined,
        comboComponents: combo.length
          ? combo.map((cc) => ({
              menuItemId: cc.componentItemId,
              // '' = no name in the JSON (the column is NOT NULL).
              ...(cc.name !== '' && { name: cc.name }),
              quantity: Number(cc.quantity),
            }))
          : undefined,
        preparationTime: f?.preparationTime,
        sortOrder: o?.sortOrder ?? i.sortOrder,
        modifiers: Object.keys(modifiers).length ? modifiers : undefined,
        modifierGroupIds: groupIds.length
          ? groupIds.map((a) => a.groupId)
          : undefined,
        foodCost: f?.foodCost !== undefined ? money(f.foodCost) : undefined,
        taxCode: i.taxCode,
        taxCategory: i.taxCategory,
        customTaxRate:
          i.customTaxRate !== undefined ? Number(i.customTaxRate) : undefined,
        barcode: i.barcode,
        barcodeFormat: i.barcodeFormat,
        mrp: i.mrp !== undefined ? money(i.mrp) : undefined,
        sku: i.sku,
        styleCode: i.styleCode,
        durationMinutes: s?.durationMinutes,
        bufferBeforeMinutes: s?.bufferBeforeMinutes,
        bufferAfterMinutes: s?.bufferAfterMinutes,
        eligibleStaffIds: staffIds.length ? staffIds.sort() : undefined,
        commissionType: s?.commissionType,
        commissionValue:
          s?.commissionValue !== undefined
            ? money(s.commissionValue)
            : undefined,
        requiresResource: s?.requiresResource,
        eligibleResourceIds: resourceIds.length
          ? resourceIds.sort()
          : undefined,
        variantAxes: axes.length
          ? axes.map((a) => ({ key: a.key, label: a.label }))
          : undefined,
        variants,
        createdAt: ts(i.createdAt),
        updatedAt: ts(i.updatedAt),
        version: i.version,
      }) as unknown as MenuItem;
    });

  const modifierGroups: ModifierGroup[] = rows.optionGroups
    .filter((g) => g.ownerItemId === undefined)
    .sort(
      byKeys(
        (g) => g.createdAt,
        (g) => g.sortOrder,
        (g) => g.id,
      ),
    )
    .map(
      (g) =>
        compact({
          id: g.id,
          name: g.name,
          translations: g.translations,
          required: g.required,
          multiSelect: g.multiSelect,
          minSelections: g.minSelections,
          maxSelections: g.maxSelections,
          options: optionsOf(g.catalogId, g.id),
          sortOrder: g.sortOrder,
          createdAt: ts(g.createdAt),
          updatedAt: ts(g.updatedAt),
          version: g.version,
        }) as ModifierGroup,
    );

  const groups: MenuGroup[] = [...rows.groups]
    .sort(
      byKeys(
        (g) => g.createdAt,
        (g) => g.sortOrder,
        (g) => g.id,
      ),
    )
    .map(
      (g) =>
        compact({
          id: g.id,
          name: g.name,
          description: g.description,
          icon: g.icon,
          color: g.color,
          itemIds: (groupItems.get(rowKey(g.catalogId, g.id)) ?? [])
            .sort(byKeys((x) => x.position))
            .map((x) => x.itemId),
          sortOrder: g.sortOrder,
          isActive: g.isActive,
          createdAt: ts(g.createdAt),
          updatedAt: ts(g.updatedAt),
          version: g.version,
        }) as MenuGroup,
    );

  const tabs: POSTab[] = [...rows.posTabs]
    .sort(
      byKeys(
        (t) => t.sortOrder,
        (t) => t.id,
      ),
    )
    .map((t) => ({
      id: t.id,
      type: t.type,
      referenceId: t.referenceId,
      sortOrder: t.sortOrder,
    }));

  return {
    categories,
    items,
    modifierGroups,
    groups,
    posLayout: tabs.length ? { tabs } : undefined,
    totalCategories: categories.length,
    totalItems: items.length,
    totalModifierGroups: modifierGroups.length,
    menuVersion: rows.head.menuVersion,
    revision: rows.head.revision,
    lastPublished: rows.head.lastPublished,
  };
}

/**
 * `MenuService.getMenu` over a blob, as a pure function (the parity tool's
 * left side): the JSON sections as stored, totals, and the head's numbers.
 */
export function menuResponseOf(
  menuData: unknown,
  head: CatalogHeadInfo,
): MenuResponse {
  const data = isObj(menuData) ? menuData : {};
  const arr = <T>(v: unknown): T[] => (v as T[]) || [];
  const categories = arr<MenuCategory>(data.categories);
  const items = arr<MenuItem>(data.items);
  const modifierGroups = arr<ModifierGroup>(data.modifierGroups);
  const groups = arr<MenuGroup>(data.groups);
  const posLayout = (data.posLayout || undefined) as MenuResponse['posLayout'];
  return {
    categories,
    items,
    modifierGroups,
    groups,
    posLayout,
    totalCategories: categories.length,
    totalItems: items.length,
    totalModifierGroups: modifierGroups.length,
    menuVersion: head.menuVersion,
    revision: head.revision,
    lastPublished: head.lastPublished,
  };
}
