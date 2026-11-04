import type {
  MenuNameTranslations,
  MenuTextTranslations,
} from '@ocopus/domain';

export interface MenuItemModifier {
  id: string;
  name: string;
  price: number;
  isDefault?: boolean;
  /**
   * `false` = this option is off (sold out) and can't be ordered; absent or
   * `true` = available. Orders with an unavailable option are refused.
   */
  isAvailable?: boolean;
  sortOrder: number;
  /** i18n PR 4: the name in Hindi / Marathi. */
  translations?: MenuNameTranslations;
}

export interface MenuItemModifiers {
  sizes?: MenuItemModifier[];
  spiceLevels?: MenuItemModifier[];
  preparation?: string[];
  addOns?: MenuItemModifier[];
  removals?: string[];
}

export interface MenuItemIngredient {
  inventoryItemId: string;
  inventoryItemName: string;
  quantityUsed: number;
  unit: string;
  costPerUnit: number;
}

export interface ComboComponent {
  menuItemId: string;
  name: string;
  quantity: number;
}

/** CAT-9: one axis of an item's variants (`{ key: 'size', label: 'Size' }`). */
export interface MenuItemVariantAxis {
  key: string;
  label: string;
}

/** CAT-9: a variant (SKU) of an item, as `GET …/menu` serves it. */
export interface MenuItemVariant {
  id: string;
  /** Axis key → value (`{ size: 'M', colour: 'Navy' }`). */
  values: Record<string, string>;
  sku?: string;
  barcode?: string;
  barcodeFormat?: string;
  /** Absent = the item's price. */
  price?: number;
  /** Absent = the item's MRP. */
  mrp?: number;
  /** Absent = available. */
  isAvailable?: boolean;
  sortOrder: number;
  /** Row version (CAT-3), for `expectedVersion`. */
  version?: number;
}

export interface MenuItem {
  id: string;
  name: string;
  description?: string;
  /** i18n PR 4: the name and description in Hindi / Marathi. */
  translations?: MenuTextTranslations;
  price: number;
  image?: string;
  /** Who to credit for a photo from a public product database. */
  imageCredit?: string;
  categoryId: string;
  isAvailable: boolean;
  isVegetarian?: boolean;
  isVegan?: boolean;
  isGlutenFree?: boolean;
  requiresKitchen?: boolean | null;
  isCombo?: boolean;
  comboComponents?: ComboComponent[];
  preparationTime?: number;
  sortOrder: number;
  modifiers?: MenuItemModifiers;
  /**
   * Library modifier groups attached to this item, in display order (BE-43).
   * Every id names a group in `MenuData.modifierGroups`; deleting a group
   * removes it here.
   */
  modifierGroupIds?: string[];
  ingredients?: MenuItemIngredient[];
  foodCost?: number;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  barcode?: string;
  barcodeFormat?: string;
  /** Stock-keeping unit (retail); unique among live items of a catalog. */
  sku?: string;
  /**
   * RX-19/RX-13: the style code a style's variants share (`DJ-24`); the till
   * searches by prefix. Not a scan code (not unique).
   */
  styleCode?: string;
  /** TAX-2: per-unit MRP (tax-inclusive ceiling). */
  mrp?: number;
  /**
   * CAT-9: the axes the item's variants are told apart by, in display order.
   * Written only through the variant routes (`PUT …/items/:id/variants`).
   */
  variantAxes?: MenuItemVariantAxis[];
  /**
   * CAT-9: the item's variants (SKUs). An item with variants is sold only by
   * variant: an order line must name one.
   */
  variants?: MenuItemVariant[];

  // ── Service fields (salon, spa, clinic) ──────────────────────────────
  //
  // A "service" is a catalog row like any other — same pricing, tax, modifiers
  // and inventory linkage — so it lives on MenuItem rather than in a second
  // catalog the money path would have to learn separately.
  //
  // `durationMinutes` is deliberately NOT `preparationTime`. Prep time is how
  // long the kitchen needs before an order is ready; duration is how much of a
  // staff member's day the booking consumes. They answer different questions
  // and a business can legitimately need both.
  /** Booked chair/room time in minutes. Drives appointment slot length. */
  durationMinutes?: number;
  /** Setup time before the service. Occupies the slot but is not billed. */
  bufferBeforeMinutes?: number;
  /** Cleanup/turnaround after the service. Occupies the slot, not billed. */
  bufferAfterMinutes?: number;
  /**
   * BusinessUser ids permitted to perform this service. Empty or absent means
   * anyone — that is the common case, so it must not require configuration.
   */
  eligibleStaffIds?: string[];
  /**
   * Commission override for this row: `percentage` or `flat`.
   *
   * Absent is the common case and means "use the staff member's rate", which
   * is how salons usually work — one split per stylist, with exceptions for
   * particular treatments. Present, it wins: an explicit rule on a service is
   * a deliberate statement about that service.
   *
   * A value of 0 is meaningful and different from absent: it means this row
   * earns nothing, even for a stylist who is otherwise on commission.
   */
  commissionType?: 'percentage' | 'flat';
  commissionValue?: number;
  /**
   * Whether this service occupies a chair, room or machine.
   *
   * Explicit rather than inferred, and deliberately *not* modelled the way
   * `eligibleStaffIds` is. There, empty means "anyone" — the right default,
   * because someone always performs the service. A resource is different: a
   * consultation or a fringe trim may need none, so an empty-means-any rule
   * would mean the day a salon adds one treatment room, every service in the
   * catalog silently starts consuming it.
   */
  requiresResource?: boolean;
  /**
   * Which resources may be used, when one is required. Empty or absent means
   * any active resource — the common case ("any chair"), which must not need
   * configuring.
   */
  eligibleResourceIds?: string[];

  createdAt: string;
  updatedAt: string;
  /**
   * CAT-3: the row's optimistic-concurrency version. Send it back as
   * `expectedVersion` on an edit; a stale one is a 409
   * `CATALOG_VERSION_CONFLICT`. Absent on menus not yet written as rows.
   */
  version?: number;
}

export interface MenuCategory {
  id: string;
  name: string;
  description?: string;
  /** i18n PR 4: the name and description in Hindi / Marathi. */
  translations?: MenuTextTranslations;
  image?: string;
  sortOrder: number;
  isActive: boolean;
  requiresKitchen?: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * CAT-3: the row's optimistic-concurrency version. Send it back as
   * `expectedVersion` on an edit; a stale one is a 409
   * `CATALOG_VERSION_CONFLICT`. Absent on menus not yet written as rows.
   */
  version?: number;
}

export interface ModifierGroupOption {
  id: string;
  name: string;
  price: number;
  isDefault?: boolean;
  /**
   * `false` = this option is off (sold out) and can't be ordered; absent or
   * `true` = available. Orders with an unavailable option are refused.
   */
  isAvailable?: boolean;
  sortOrder: number;
  /** i18n PR 4: the name in Hindi / Marathi. */
  translations?: MenuNameTranslations;
}

export interface ModifierGroup {
  id: string;
  name: string;
  /** i18n PR 4: the name in Hindi / Marathi. */
  translations?: MenuNameTranslations;
  required: boolean;
  multiSelect: boolean;
  minSelections?: number;
  maxSelections?: number;
  options: ModifierGroupOption[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /**
   * CAT-3: the row's optimistic-concurrency version. Send it back as
   * `expectedVersion` on an edit; a stale one is a 409
   * `CATALOG_VERSION_CONFLICT`. Absent on menus not yet written as rows.
   */
  version?: number;
}

export interface MenuGroup {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  itemIds: string[];
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * CAT-3: the row's optimistic-concurrency version. Send it back as
   * `expectedVersion` on an edit; a stale one is a 409
   * `CATALOG_VERSION_CONFLICT`. Absent on menus not yet written as rows.
   */
  version?: number;
}

export interface POSTab {
  id: string;
  type: 'category' | 'group';
  referenceId: string;
  sortOrder: number;
}

export interface POSLayout {
  tabs: POSTab[];
}

export interface MenuData {
  categories: MenuCategory[];
  items: MenuItem[];
  modifierGroups: ModifierGroup[];
  groups?: MenuGroup[];
  posLayout?: POSLayout;
}

export interface MenuResponse {
  categories: MenuCategory[];
  items: MenuItem[];
  modifierGroups: ModifierGroup[];
  groups?: MenuGroup[];
  posLayout?: POSLayout;
  totalCategories: number;
  totalItems: number;
  totalModifierGroups: number;
  menuVersion: number;
  /** Catalog revision (BE-READ-02), bumped by every catalog write. */
  revision: number;
  lastPublished?: string;
}
