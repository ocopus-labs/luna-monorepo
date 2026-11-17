import {
  Injectable,
  Optional,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import {
  ITEM_PLAIN_FIELDS,
  applyDiff,
  applyImageCredit,
  assertModifierGroupRules,
  escapeLike,
  itemsPage,
  resolveItemModifierGroups,
} from './menu-catalog.util';
import {
  menuOptionIds,
  reconcileGroupOptions,
  reconcileItemModifiers,
} from './menu-option-ids';
import { assertSizesHaveBase } from './menu-size-base';
import {
  applyTranslations,
  withOptionTranslations,
} from './menu-translations.util';
import { PrismaService } from 'src/modules/prisma';
import { CloudinaryService } from 'src/lib/common/upload/cloudinary.service';
import {
  CreateMenuItemDto,
  UpdateMenuItemDto,
  CreateCategoryDto,
  UpdateCategoryDto,
  CreateModifierGroupDto,
  UpdateModifierGroupDto,
  MenuItemOptionalFieldsDto,
  CreateGroupDto,
  UpdateGroupDto,
  SavePOSLayoutDto,
} from './dto';
import {
  MenuItem,
  MenuCategory,
  MenuData,
  MenuGroup,
  MenuResponse,
  ModifierGroup,
  ModifierGroupOption,
  ComboComponent,
  POSLayout,
} from './interfaces';
import { RecipeService, loadInventoryFlags } from 'src/modules/inventory';
import { AuditLogService } from 'src/lib/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  catalogScopesForSections,
  pricedLeavesNeedsPrice,
  requiresKitchenByDefault,
  showsUnpriced,
} from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import {
  assertStyleCodeFree,
  BrandCatalogRepository,
  oneItemScopeUnlessStyle,
  CatalogReader,
  CatalogRepository,
  isBrandOwner,
  NO_CATALOG_CHANGE,
  type CatalogChanges,
  type CatalogWriteOwner,
  type CatalogWriteResult,
  type CatalogWriteScope,
  type CatalogMutation,
  type ExpectedVersion,
} from 'src/modules/catalog';
import { MENU_TEMPLATES, type TemplateItem } from './config/menu-templates';
import { MenuVariantGenerateService } from './menu-variant-generate.service';
import { getDefaultCategories } from './config/default-categories';
import { auditBrandMembers } from './menu-brand-audit';

type AuditContext = { ipAddress?: string; userAgent?: string };

/** A menu section a write touches (for the `catalog:changed` scopes). */
type MenuSection =
  'categories' | 'items' | 'modifierGroups' | 'groups' | 'posLayout';

/** Pre-transaction results for an item body: the image and checked roster ids. */
interface PreparedItemFields {
  /** `undefined` = untouched, `null` = clear, a URL = set. */
  image?: string | null;
}

const findById = <T extends { id: string }>(list: readonly T[], id: string) =>
  list.find((x) => x.id === id);

@Injectable()
export class MenuService {
  private readonly logger = new Logger(MenuService.name);

  constructor(
    private prisma: PrismaService,
    private cloudinaryService: CloudinaryService,
    private readonly recipeService: RecipeService,
    private readonly auditLogService: AuditLogService,
    private readonly eventEmitter: EventEmitter2,
    private readonly catalog: CatalogRepository,
    private readonly reader: CatalogReader,
    // CAT-8: brand-catalog writes (franchise HQ routes only). Optional only
    // so the existing hand-built specs can omit it.
    @Optional()
    private readonly brand?: BrandCatalogRepository,
    // QA ONB-2: retail templates' variants. Optional only so hand-built
    // specs can omit it.
    @Optional()
    private readonly variantGenerator?: MenuVariantGenerateService,
  ) {}

  /** A write target for logs: the business id or `franchise <id>`. */
  private label(target: CatalogWriteOwner): string {
    return isBrandOwner(target)
      ? `franchise ${target.franchiseId} (brand catalog)`
      : `business ${target}`;
  }

  /**
   * The audit row(s) of a catalog write. A business write: one tenant row,
   * as before. CAT-8, a brand write: one tenant row on every member outlet
   * (its menu changed; franchise-plan §4 "outlet-touching mutations write a
   * tenant audit row on the outlet"), `details.franchiseId` naming the
   * brand. Cross-tenant by design: the HQ route already checked franchise
   * access, and only the franchise's members get a row.
   */
  private async audit(
    target: CatalogWriteOwner,
    userId: string,
    action: string,
    resource: string,
    resourceId: string | null,
    details: Record<string, unknown>,
    context?: AuditContext,
  ): Promise<void> {
    if (!isBrandOwner(target)) {
      await this.auditLogService.create(
        target,
        userId,
        action,
        resource,
        resourceId,
        details,
        context,
      );
      return;
    }
    await auditBrandMembers(
      this.prisma,
      target.franchiseId,
      userId,
      action,
      resource,
      resourceId,
      details,
      context,
    );
  }

  /**
   * Upload image to Cloudinary if it's a base64 string
   */
  private async processImage(imageData?: string): Promise<string | undefined> {
    if (!imageData) return undefined;

    // Reject blob URLs - they are browser-only and cannot be processed server-side
    if (imageData.startsWith('blob:')) {
      throw new BadRequestException(
        'Blob URLs are not supported. Please upload the image as base64 data.',
      );
    }

    // If it's a base64 data URL, upload to Cloudinary. The upload service already
    // reports the actionable reason (bad image -> 400, service/credentials
    // problem -> 503), so pass it through instead of flattening every cause to
    // "Failed to upload image".
    if (imageData.startsWith('data:')) {
      const uploadResult = await this.cloudinaryService.uploadImage(
        imageData,
        'menu-items',
      );
      return uploadResult.url;
    }

    // If it's already a URL, return as-is
    return imageData;
  }

  /**
   * The full menu of a business (`GET …/menu`): one statement over the
   * catalog rows (`CatalogReader.menu`), the only source since CAT-7a.
   */
  async getMenu(businessId: string): Promise<MenuResponse> {
    return this.reader.menu(businessId);
  }

  /**
   * RX-17 (CAT-10a): what changed in the menu since `since` (one
   * statement, `CatalogReader.changes`): the changed items as `getMenu`
   * serves them, the ids that left, the small collections in full; or
   * `full: true` when the change records don't cover the range.
   */
  async getCatalogChanges(
    businessId: string,
    since: number,
  ): Promise<CatalogChanges> {
    return this.reader.changes(businessId, since);
  }

  /**
   * The menu a set of order lines needs (CAT-4, order pricing): the named
   * items with their combo components, option groups and categories, and
   * the revision, in one statement.
   */
  async getPricingMenu(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<MenuResponse> {
    return this.reader.pricingMenu(businessId, itemIds);
  }

  /**
   * The live items with these ids (missing, archived or hidden ones are
   * absent), with their attached groups resolvable from `modifierGroups`.
   * Combo components are NOT loaded: never price from this, price order
   * lines with `getPricingMenu` (as `createOrder` does).
   */
  async getItemsByIds(
    businessId: string,
    itemIds: readonly string[],
  ): Promise<Pick<MenuResponse, 'items' | 'modifierGroups' | 'revision'>> {
    const menu = await this.reader.items(businessId, itemIds);
    const wanted = new Set(itemIds);
    return {
      items: menu.items.filter((i) => wanted.has(i.id)),
      modifierGroups: menu.modifierGroups,
      revision: menu.revision,
    };
  }

  /**
   * Get or create menu record for a business (publish only: catalog writes
   * create the head inside their own transaction).
   */
  private async getOrCreateMenuRecord(businessId: string) {
    // The head's numbers only (the retired JSON column is never read).
    const select = {
      id: true,
      menuVersion: true,
      revision: true,
      lastPublished: true,
    } as const;
    // One head per business (UNIQUE business_id, CAT-7a): an upsert, so two
    // first publishes can't race into a duplicate.
    return this.prisma.catalogHead.upsert({
      where: { businessId },
      create: { businessId, menuVersion: 1.0 },
      update: {},
      select,
    });
  }

  /**
   * Every catalog write (CAT-3, foundations plan §3.5): `mutate` edits the
   * menu assembled from the business's rows, read under the head-row lock
   * inside one transaction, and the repository writes only the rows that
   * changed (optimistic `version` per row), bumps the revision and records
   * the change feed and price book rows.
   * Two concurrent edits of different rows (even in the same section) both
   * survive (CAT-04); an `expect`ed version that moved is a 409. The signal
   * goes out only after commit (BE-READ-02).
   */
  private async writeCatalog<T>(
    target: CatalogWriteOwner,
    sections: readonly MenuSection[],
    mutate: CatalogMutation<T>,
    expect: ExpectedVersion[] = [],
    /**
     * Catalog-write scale: the items the edit touches, when it touches
     * nothing else (outlet writes are then planned from those items only;
     * `CatalogRepository.write`). Ignored for brand writes.
     */
    scope?: CatalogWriteScope,
  ): Promise<CatalogWriteResult<T>> {
    if (isBrandOwner(target)) {
      // CAT-8 (§3.5): the brand rows, then every member outlet bumped in the
      // same transaction; each outlet hears `catalog:changed` after commit.
      if (!this.brand) throw new Error('brand catalog writes are not wired');
      const out = await this.brand.writeBrand(target.franchiseId, mutate, {
        expect,
      });
      if (out.written) {
        const scopes = catalogScopesForSections(sections);
        for (const m of out.members) {
          emitCatalogChanged(
            this.eventEmitter,
            m.businessId,
            m.revision,
            scopes,
          );
        }
      }
      return out;
    }
    const businessId = target;
    const out = await this.catalog.write(businessId, mutate, {
      expect,
      ...(scope && { scope }),
    });
    if (out.written) {
      emitCatalogChanged(
        this.eventEmitter,
        businessId,
        out.revision,
        catalogScopesForSections(sections),
      );
    }
    return out;
  }

  /** CAT-3: the business type the category defaults read (null for a brand). */
  private async businessTypeOf(
    target: CatalogWriteOwner,
  ): Promise<string | null> {
    // CAT-8: a brand has no business type; unknown = kitchen (food default).
    if (isBrandOwner(target)) return null;
    const business = await this.prisma.business.findUnique({
      where: { id: target },
      select: { type: true },
    });
    return business?.type ?? null;
  }

  /**
   * CAT-3 default for a new category: food businesses send it to the
   * kitchen; CQ-23 (CE-4): a café's bakery or dessert category doesn't.
   */
  private async defaultRequiresKitchen(
    target: CatalogWriteOwner,
    categoryName?: string,
  ): Promise<boolean> {
    return requiresKitchenByDefault(
      await this.businessTypeOf(target),
      categoryName,
    );
  }

  // ==================== CATEGORY OPERATIONS ====================

  /**
   * Get all categories
   */
  async getCategories(businessId: string): Promise<MenuCategory[]> {
    return this.reader.categories(businessId);
  }

  /**
   * Get category by ID
   */
  async getCategoryById(
    businessId: string,
    categoryId: string,
  ): Promise<MenuCategory> {
    const categories = await this.getCategories(businessId);
    const category = categories.find((c) => c.id === categoryId);

    if (!category) {
      throw new NotFoundException(`Category with ID ${categoryId} not found`);
    }

    return category;
  }

  /** A new category on `menu` (pushed), defaults filled. */
  private addCategory(
    menu: MenuData,
    dto: CreateCategoryDto,
    imageUrl: string | undefined,
    requiresKitchen: boolean,
  ): MenuCategory {
    const now = new Date().toISOString();
    const category: MenuCategory = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      image: imageUrl,
      sortOrder: dto.sortOrder ?? menu.categories.length + 1,
      isActive: dto.isActive ?? true,
      requiresKitchen: dto.requiresKitchen ?? requiresKitchen,
      createdAt: now,
      updatedAt: now,
    };
    applyTranslations(category, dto.translations, { description: true });
    menu.categories.push(category);
    return category;
  }

  /**
   * Create a new category. `requiresKitchen` defaults from the business type
   * (restaurant, cafe, bar, food truck: true; others: false; CAT-3).
   */
  async createCategory(
    target: CatalogWriteOwner,
    dto: CreateCategoryDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuCategory> {
    const imageUrl = await this.processImage(dto.image);
    const requiresKitchen =
      dto.requiresKitchen ??
      (await this.defaultRequiresKitchen(target, dto.name));

    const { result: id, menu } = await this.writeCatalog(
      target,
      ['categories'],
      (draft) => this.addCategory(draft, dto, imageUrl, requiresKitchen).id,
    );
    const category = findById(menu.categories, id);
    await this.audit(
      target,
      userId,
      'CREATE',
      'menu_category',
      null,
      { categoryId: id, name: category.name },
      context,
    );

    this.logger.log(
      `Category created: ${category.name} (${id}) for ${this.label(target)}`,
    );
    return category;
  }

  /**
   * Update a category. A diff: `null` clears `description` / `image`.
   */
  async updateCategory(
    target: CatalogWriteOwner,
    categoryId: string,
    dto: UpdateCategoryDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuCategory> {
    const image =
      dto.image === null
        ? null
        : dto.image !== undefined
          ? await this.processImage(dto.image)
          : undefined;

    const { menu } = await this.writeCatalog(
      target,
      ['categories'],
      (draft) => {
        const index = draft.categories.findIndex((c) => c.id === categoryId);
        if (index === -1) {
          throw new NotFoundException(
            `Category with ID ${categoryId} not found`,
          );
        }
        const updated: MenuCategory = applyDiff(
          { ...draft.categories[index] },
          dto,
          ['name', 'description', 'sortOrder', 'isActive', 'requiresKitchen'],
        );
        if (image === null) delete updated.image;
        else if (image !== undefined) updated.image = image;
        applyTranslations(updated, dto.translations, { description: true });
        updated.updatedAt = new Date().toISOString();
        draft.categories[index] = updated;
      },
      [{ kind: 'category', id: categoryId, version: dto.expectedVersion }],
    );
    await this.audit(
      target,
      userId,
      'UPDATE',
      'menu_category',
      null,
      { categoryId, updatedFields: editedFields(dto) },
      context,
    );

    return findById(menu.categories, categoryId);
  }

  /**
   * Delete a category. Refused while it has items; its POS tabs go with it.
   */
  async deleteCategory(
    target: CatalogWriteOwner,
    categoryId: string,
    userId: string,
    context?: AuditContext,
  ): Promise<void> {
    await this.writeCatalog(target, ['categories', 'posLayout'], (draft) => {
      if (!findById(draft.categories, categoryId)) {
        throw new NotFoundException(`Category with ID ${categoryId} not found`);
      }
      const count = draft.items.filter(
        (i) => i.categoryId === categoryId,
      ).length;
      if (count > 0) {
        throw new BadRequestException(
          `Cannot delete category with ${count} items. Move or delete items first.`,
        );
      }
      draft.categories = draft.categories.filter((c) => c.id !== categoryId);
      if (draft.posLayout) {
        draft.posLayout = {
          tabs: draft.posLayout.tabs.filter(
            (t) => !(t.type === 'category' && t.referenceId === categoryId),
          ),
        };
      }
    });
    await this.audit(
      target,
      userId,
      'DELETE',
      'menu_category',
      null,
      { categoryId },
      context,
    );

    this.logger.log(
      `Category deleted: ${categoryId} for ${this.label(target)}`,
    );
  }

  /**
   * Reorder categories. The listed ids come first, in order; categories left
   * out keep their relative order after them (a partial list used to delete
   * every unlisted category). An unknown id is a 400.
   */
  async reorderCategories(
    target: CatalogWriteOwner,
    categoryIds: string[],
    userId: string,
  ): Promise<MenuCategory[]> {
    const { menu } = await this.writeCatalog(
      target,
      ['categories'],
      (draft) => {
        const byId = new Map(draft.categories.map((c) => [c.id, c]));
        const unknown = categoryIds.filter((id) => !byId.has(id));
        if (unknown.length > 0) {
          throw new BadRequestException(
            `Categories not found: ${unknown.join(', ')}`,
          );
        }
        const listed = new Set(categoryIds);
        const rest = [...draft.categories]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .filter((c) => !listed.has(c.id));
        const now = new Date().toISOString();
        draft.categories = [
          ...categoryIds.map((id) => byId.get(id)),
          ...rest,
        ].map((category, index) => ({
          ...category,
          sortOrder: index + 1,
          updatedAt: now,
        }));
      },
    );
    await this.audit(target, userId, 'REORDER', 'menu_categories', null, {
      categoryIds,
    });

    return [...menu.categories].sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // ==================== MENU ITEM OPERATIONS ====================

  /**
   * One page of items, searched, filtered, sorted and counted in Postgres
   * (GAPS-17, CAT-4): one statement over the indexed catalog rows, never
   * loading other pages into memory. `q` matches name, description,
   * barcode, SKU or style code, or a variant's barcode or SKU
   * (case-insensitive, literal); `stock: 'out'` keeps items whose stock links
   * all have nothing on hand (UI-4b). Order is the item `sortOrder`, then
   * creation.
   */
  async getItems(
    businessId: string,
    categoryId?: string,
    options?: {
      limit?: number;
      offset?: number;
      page?: number;
      q?: string;
      isAvailable?: boolean;
      stock?: 'out';
    },
  ): Promise<{
    items: MenuItem[];
    total: number;
    limit: number;
    offset: number;
    page: number;
    hasMore: boolean;
  }> {
    const { limit, offset, page } = itemsPage(options);
    const out = await this.reader.itemsPage(businessId, {
      ...itemsPageFilters(categoryId, options),
      limit,
      offset,
    });
    return {
      items: out.items,
      total: out.total,
      limit,
      offset,
      page,
      hasMore: offset + out.items.length < out.total,
    };
  }

  /**
   * Get item by ID
   */
  async getItemById(businessId: string, itemId: string): Promise<MenuItem> {
    const { items } = await this.getItemsByIds(businessId, [itemId]);
    const item = items.find((i) => i.id === itemId);

    if (!item) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }

    return item;
  }

  /**
   * Look up a menu item by barcode
   */
  async getItemByBarcode(
    businessId: string,
    barcode: string,
  ): Promise<MenuItem> {
    // A repeated query param arrives as an array: a 400, not a SQL error.
    if (typeof barcode !== 'string') {
      throw new BadRequestException('barcode must be a single value');
    }
    const item = await this.reader.itemByCode(businessId, 'barcode', barcode);

    if (!item) {
      throw new NotFoundException(
        `Menu item with barcode ${barcode} not found`,
      );
    }

    return item;
  }

  /** Look up a live menu item by SKU (CAT-4: an index probe on the rows). */
  async getItemBySku(businessId: string, sku: string): Promise<MenuItem> {
    if (typeof sku !== 'string') {
      throw new BadRequestException('sku must be a single value');
    }
    const item = await this.reader.itemByCode(businessId, 'sku', sku);
    if (!item) {
      throw new NotFoundException(`Menu item with SKU ${sku} not found`);
    }
    return item;
  }

  /**
   * The parts of an item body that need I/O, done before the transaction:
   * the image upload, and checking that every staff member / resource named
   * belongs to this business's roster.
   */
  private async prepareItemFields(
    target: CatalogWriteOwner,
    dto: MenuItemOptionalFieldsDto,
  ): Promise<PreparedItemFields> {
    if (isBrandOwner(target)) {
      // CAT-8: staff, resources and recipes belong to each outlet, never to
      // a brand row (outlets keep their own recipes of brand items).
      if (dto.eligibleStaffIds?.length || dto.eligibleResourceIds?.length) {
        throw new BadRequestException(
          'Brand items can’t name team members or resources: each outlet sets those.',
        );
      }
      if (dto.ingredients !== undefined && dto.ingredients !== null) {
        throw new BadRequestException(
          'Brand items carry no recipe: each outlet keeps its own.',
        );
      }
    }
    const businessId = isBrandOwner(target) ? '' : target;
    const prepared: PreparedItemFields = {};
    if (dto.image === null) prepared.image = null;
    else if (dto.image !== undefined) {
      prepared.image = await this.processImage(dto.image);
    }

    if (dto.eligibleStaffIds?.length) {
      const found = await this.prisma.businessUser.findMany({
        where: {
          businessId,
          id: { in: dto.eligibleStaffIds },
          status: { not: 'removed' },
        },
        select: { id: true },
      });
      const known = new Set(found.map((m) => m.id));
      const missing = dto.eligibleStaffIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        throw new BadRequestException(
          `Team members not found: ${missing.join(', ')}`,
        );
      }
    }
    if (dto.eligibleResourceIds?.length) {
      const found = await this.prisma.resource.findMany({
        where: {
          businessId,
          id: { in: dto.eligibleResourceIds },
        },
        select: { id: true },
      });
      const known = new Set(found.map((r) => r.id));
      const missing = dto.eligibleResourceIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        throw new BadRequestException(
          `Resources not found: ${missing.join(', ')}`,
        );
      }
    }
    return prepared;
  }

  /**
   * Resolve the item fields that aren't plain copies (image, modifiers,
   * attached groups, combo components, ingredients) against the menu read
   * under the lock, and check the references a body carries: everything
   * named must belong to this menu, and a barcode must be unique in the
   * business. Mutates `item`. Pure (the I/O is in `prepareItemFields`).
   */
  private applyItemFields(
    item: MenuItem,
    dto: MenuItemOptionalFieldsDto,
    prepared: PreparedItemFields,
    menu: {
      items: MenuItem[];
      modifierGroups: ModifierGroup[];
      previous?: MenuItem;
    },
  ): {
    ingredients?:
      { inventoryItemId: string; quantityUsed: number; unit: string }[] | null;
  } {
    const target = item as unknown as Record<string, unknown>;

    if (prepared.image === null) delete item.image;
    else if (prepared.image !== undefined) item.image = prepared.image;
    applyImageCredit(item, dto, prepared.image);

    // i18n PR 4: names in Hindi / Marathi, normalised; never priced.
    applyTranslations(item, dto.translations, { description: true });

    if (dto.modifiers === null) {
      delete item.modifiers;
    } else if (dto.modifiers !== undefined) {
      // CQ-1: one size at the item's price (extra 0); nothing written if not.
      assertSizesHaveBase(dto.modifiers.sizes);
      // Existing option ids survive the edit (BE-04), checked against every
      // option of the rows read under the lock.
      item.modifiers = withOptionTranslations(
        reconcileItemModifiers(
          menu.previous?.modifiers,
          dto.modifiers,
          menuOptionIds(menu.items, menu.modifierGroups, { itemId: item.id }),
        ),
      );
    }

    if (dto.modifierGroupIds === null) {
      delete item.modifierGroupIds;
    } else if (dto.modifierGroupIds !== undefined) {
      this.assertModifierGroupsExist(dto.modifierGroupIds, menu.modifierGroups);
      item.modifierGroupIds = [...dto.modifierGroupIds];
    }

    if (dto.comboComponents === null) {
      delete item.comboComponents;
    } else if (dto.comboComponents !== undefined) {
      item.comboComponents = this.resolveComboComponents(
        item.id,
        dto.comboComponents,
        menu.items,
      );
    }

    // Recipes live in `recipes` now (inventory-brief §6.3, BE-INV-09): the
    // menu's `ingredients` / `foodCost` are no longer written (food cost is
    // computed on read). A legacy `ingredients` body becomes the base recipe
    // after the item is saved.
    delete target.ingredients;
    delete target.foodCost;
    const ingredients =
      dto.ingredients === undefined
        ? undefined
        : dto.ingredients === null
          ? null
          : dto.ingredients.map((i) => ({
              inventoryItemId: i.inventoryItemId,
              quantityUsed: i.quantityUsed,
              unit: i.unit,
            }));

    // CAT-33: one barcode per business. Only checked when the body sets one,
    // so a duplicate already in the data doesn't block unrelated edits. A
    // barcode shares the catalog's code namespace (`catalog_codes`) with every
    // item and variant barcode and SKU, so a variant's code clashes too.
    if (dto.barcode && item.barcode) {
      const clash = codeOwner(menu.items, item.id, item.barcode);
      if (clash) {
        throw codeTakenBy('barcode', item.barcode, clash.name);
      }
    }

    // RX-13: codes are trimmed and a blank one is cleared (the DTO does it
    // too; callers inside the API, the seed and imports may not).
    for (const key of ['sku', 'styleCode'] as const) {
      const v = item[key];
      if (typeof v !== 'string') continue;
      const t = v.trim();
      if (t) item[key] = t;
      else delete item[key];
    }

    // RX-13: an item SKU shares one namespace with every barcode/SKU of the
    // catalog's items and variants (`catalog_codes`). Named here; the rows
    // refuse it anyway.
    if (dto.sku && item.sku) {
      const clash = codeOwner(menu.items, item.id, item.sku);
      if (clash) throw codeTakenBy('sku', item.sku, clash.name);
    }

    // CQ-29: one style code per product of the catalog (no case or spaces),
    // checked when the body sets or changes it, so a duplicate already in
    // the data doesn't block unrelated edits. An update that sets one plans
    // from the whole catalog (`updateItem`), so `menu.items` has them all.
    if (dto.styleCode) {
      assertStyleCodeFree(
        menu.items,
        item.id,
        item.styleCode,
        menu.previous?.styleCode,
      );
    }

    return { ingredients };
  }

  private assertModifierGroupsExist(
    ids: readonly string[],
    groups: readonly ModifierGroup[],
  ): void {
    const known = new Set(groups.map((g) => g.id));
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(
        `Modifier groups not found: ${missing.join(', ')}`,
      );
    }
  }

  /**
   * Combo components must be other items of this menu, each once. The stored
   * name is the component's current name, not the client's copy.
   */
  private resolveComboComponents(
    itemId: string,
    components: ReadonlyArray<{ menuItemId: string; quantity: number }>,
    items: readonly MenuItem[],
  ): ComboComponent[] {
    const byId = new Map(items.map((i) => [i.id, i]));
    const seen = new Set<string>();
    return components.map((c) => {
      if (c.menuItemId === itemId) {
        throw new BadRequestException('A combo cannot contain itself');
      }
      if (seen.has(c.menuItemId)) {
        throw new BadRequestException(
          `Combo component ${c.menuItemId} is listed twice; set its quantity instead`,
        );
      }
      seen.add(c.menuItemId);
      const component = byId.get(c.menuItemId);
      if (!component) {
        throw new BadRequestException(
          `Combo component ${c.menuItemId} not found`,
        );
      }
      return {
        menuItemId: component.id,
        name: component.name,
        quantity: c.quantity,
      };
    });
  }

  /** A new item on `menu` (pushed); returns it and its legacy recipe body. */
  private addItem(
    menu: MenuData,
    dto: CreateMenuItemDto,
    prepared: PreparedItemFields,
  ) {
    if (!findById(menu.categories, dto.categoryId)) {
      throw new BadRequestException(
        `Category with ID ${dto.categoryId} not found`,
      );
    }
    const now = new Date().toISOString();
    const inCategory = menu.items.filter(
      (i) => i.categoryId === dto.categoryId,
    ).length;
    const item = applyDiff(
      { id: uuidv4(), createdAt: now, updatedAt: now } as MenuItem,
      dto,
      ITEM_PLAIN_FIELDS,
    );
    item.isAvailable ??= true;
    item.sortOrder ??= inCategory + 1;
    const { ingredients } = this.applyItemFields(item, dto, prepared, {
      items: menu.items,
      modifierGroups: menu.modifierGroups,
    });
    menu.items.push(item);
    return { item, ingredients };
  }

  /**
   * Create a new menu item. Every field the update accepts is stored here too
   * (BE-18): the plain fields come from one list, the rest are resolved.
   */
  async createItem(
    target: CatalogWriteOwner,
    dto: CreateMenuItemDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const prepared = await this.prepareItemFields(target, dto);
    const { result, menu } = await this.writeCatalog(
      target,
      ['items'],
      (draft) => {
        const { item, ingredients } = this.addItem(draft, dto, prepared);
        return { id: item.id, ingredients };
      },
    );
    const item = findById(menu.items, result.id);

    if (result.ingredients?.length && !isBrandOwner(target)) {
      await this.recipeService.saveLegacyIngredients(
        target,
        item.id,
        result.ingredients,
        userId,
      );
    }

    await this.audit(
      target,
      userId,
      'CREATE',
      'menu_item',
      null,
      { itemId: item.id, name: item.name },
      context,
    );

    this.logger.log(
      `Menu item created: ${item.name} (${item.id}) for ${this.label(target)}`,
    );
    return item;
  }

  /**
   * Update a menu item. A diff: absent keys are unchanged, `null` clears an
   * optional field (it is removed from the item). Only the known item fields
   * are copied, so a body can't overwrite `id` or the timestamps. With
   * `expectedVersion`, a row someone else saved since is a 409 (CAT-3).
   */
  async updateItem(
    target: CatalogWriteOwner,
    itemId: string,
    dto: UpdateMenuItemDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const expect: ExpectedVersion[] = [
      { kind: 'item', id: itemId, version: dto.expectedVersion },
    ];
    const prepared = await this.prepareItemFields(target, dto);

    // The legacy recipe first: a 422 (unit, ingredient) leaves the item as it
    // was. So the item must exist (and not be stale) before it is written.
    if (dto.ingredients !== undefined && !isBrandOwner(target)) {
      const businessId = target;
      const current = await this.getItemById(businessId, itemId);
      if (
        dto.expectedVersion !== undefined &&
        (current.version ?? 1) !== dto.expectedVersion
      ) {
        throw new ConflictException({
          code: 'CATALOG_VERSION_CONFLICT',
          message:
            'This was changed by someone else since you opened it. Reload to see their changes.',
          details: {
            kind: 'item',
            id: itemId,
            currentVersion: current.version ?? 1,
          },
        });
      }
      await this.recipeService.saveLegacyIngredients(
        businessId,
        itemId,
        dto.ingredients?.map((i) => ({
          inventoryItemId: i.inventoryItemId,
          quantityUsed: i.quantityUsed,
          unit: i.unit,
        })) ?? null,
        userId,
      );
    }

    const { menu } = await this.writeCatalog(
      target,
      ['items'],
      (draft) => {
        const index = draft.items.findIndex((i) => i.id === itemId);
        if (index === -1) {
          throw new NotFoundException(`Menu item with ID ${itemId} not found`);
        }
        if (dto.categoryId && !findById(draft.categories, dto.categoryId)) {
          throw new BadRequestException(
            `Category with ID ${dto.categoryId} not found`,
          );
        }
        const previous = draft.items[index];
        const updated = editedItem(previous, dto);
        this.applyItemFields(updated, dto, prepared, {
          items: draft.items,
          modifierGroups: draft.modifierGroups,
          previous,
        });
        updated.updatedAt = new Date().toISOString();
        draft.items[index] = updated;
      },
      expect,
      itemEditScope(itemId, dto),
    );

    await this.audit(
      target,
      userId,
      'UPDATE',
      'menu_item',
      null,
      { itemId, updatedFields: editedFields(dto) },
      context,
    );

    return findById(menu.items, itemId);
  }

  /**
   * Delete a menu item. It leaves the quick groups that held it and every
   * staff member's favorites (CAT-32). The row is archived, never deleted,
   * so history and combos that name it keep resolving it (CAT-3).
   */
  async deleteItem(
    target: CatalogWriteOwner,
    itemId: string,
    userId: string,
    context?: AuditContext,
  ): Promise<void> {
    await this.writeCatalog(target, ['items', 'groups'], (draft) => {
      if (!findById(draft.items, itemId)) {
        throw new NotFoundException(`Menu item with ID ${itemId} not found`);
      }
      draft.items = draft.items.filter((i) => i.id !== itemId);
      const now = new Date().toISOString();
      draft.groups = draft.groups?.map((g) =>
        g.itemIds?.includes(itemId)
          ? {
              ...g,
              itemIds: g.itemIds.filter((id) => id !== itemId),
              updatedAt: now,
            }
          : g,
      );
    });
    // CAT-8: a brand item is archived for every outlet; each outlet's
    // favorites, recipes and stock states of it stay (history, re-adds).
    if (!isBrandOwner(target)) {
      const businessId = target;
      await this.prisma.staffFavorite.deleteMany({
        where: { businessId, menuItemId: itemId },
      });
      // Its recipes and stock states go with it.
      await this.recipeService.deleteForMenuItem(businessId, itemId);
    }
    await this.audit(
      target,
      userId,
      'DELETE',
      'menu_item',
      null,
      { itemId },
      context,
    );

    this.logger.log(`Menu item deleted: ${itemId} for ${this.label(target)}`);
  }

  /**
   * Toggle item availability: flipped on the row read under the lock, so two
   * taps never read the same stale value.
   */
  async toggleItemAvailability(
    target: CatalogWriteOwner,
    itemId: string,
    userId: string,
  ): Promise<MenuItem> {
    let isAvailable = false;
    const { menu } = await this.writeCatalog(
      target,
      ['items'],
      (draft) => {
        const index = draft.items.findIndex((i) => i.id === itemId);
        if (index === -1) {
          throw new NotFoundException(`Menu item with ID ${itemId} not found`);
        }
        isAvailable = !draft.items[index].isAvailable;
        if (showsUnpriced(draft.items[index], { isAvailable })) {
          throw needsPriceError([itemId]);
        }
        draft.items[index] = {
          ...draft.items[index],
          isAvailable,
          updatedAt: new Date().toISOString(),
        };
      },
      [],
      { items: [itemId] },
    );
    await this.audit(target, userId, 'UPDATE', 'menu_item', null, {
      itemId,
      updatedFields: ['isAvailable'],
    });
    return findById(menu.items, itemId);
  }

  /**
   * Bulk update item availability. Every id must be an item of this menu
   * (404 naming the missing ones, nothing written).
   */
  async bulkUpdateAvailability(
    target: CatalogWriteOwner,
    itemIds: string[],
    isAvailable: boolean,
    userId: string,
  ): Promise<MenuItem[]> {
    const wanted = new Set(itemIds);
    const { menu } = await this.writeCatalog(
      target,
      ['items'],
      (draft) => {
        const known = new Set(draft.items.map((i) => i.id));
        const missingIds = itemIds.filter((id) => !known.has(id));
        if (missingIds.length > 0) {
          throw new NotFoundException(
            `Menu items not found: ${missingIds.join(', ')}`,
          );
        }
        const unpriced = draft.items
          .filter((i) => wanted.has(i.id) && showsUnpriced(i, { isAvailable }))
          .map((i) => i.id);
        if (unpriced.length) throw needsPriceError(unpriced);
        const now = new Date().toISOString();
        for (const item of draft.items) {
          if (!wanted.has(item.id)) continue;
          item.isAvailable = isAvailable;
          item.updatedAt = now;
        }
      },
      [],
      { items: itemIds },
    );
    await this.audit(target, userId, 'BULK_UPDATE', 'menu_items', null, {
      itemIds,
      isAvailable,
    });

    return menu.items.filter((i) => wanted.has(i.id));
  }

  /**
   * Bulk update item prices. Prices arrive validated (finite, ≥ 0, two
   * decimals); every id must be an item of this menu and appear once.
   */
  async bulkUpdatePrices(
    target: CatalogWriteOwner,
    userId: string,
    updates: { itemId: string; newPrice: number }[],
  ): Promise<{ updatedCount: number; items: MenuItem[] }> {
    const updateMap = new Map(updates.map((u) => [u.itemId, u.newPrice]));
    if (updateMap.size !== updates.length) {
      throw new BadRequestException('Each item can appear only once');
    }

    const { result: audit, menu } = await this.writeCatalog(
      target,
      ['items'],
      (draft) => {
        const known = new Set(draft.items.map((i) => i.id));
        const missingIds = updates
          .map((u) => u.itemId)
          .filter((id) => !known.has(id));
        if (missingIds.length > 0) {
          throw new NotFoundException(
            `Menu items not found: ${missingIds.join(', ')}`,
          );
        }
        const now = new Date().toISOString();
        const changes: {
          itemId: string;
          oldPrice: number;
          newPrice: number;
        }[] = [];
        for (const item of draft.items) {
          const newPrice = updateMap.get(item.id);
          if (newPrice === undefined) continue;
          changes.push({ itemId: item.id, oldPrice: item.price, newPrice });
          // RX-71: an item that waited for a price goes on the till with it.
          if (pricedLeavesNeedsPrice(item, { price: newPrice })) {
            item.isAvailable = true;
          }
          item.price = newPrice;
          item.updatedAt = now;
        }
        return changes;
      },
      [],
      { items: [...updateMap.keys()] },
    );
    const updatedItems = menu.items.filter((i) => updateMap.has(i.id));

    await this.audit(target, userId, 'BULK_UPDATE', 'menu_items', null, {
      action: 'bulk_price_update',
      updatedCount: updatedItems.length,
      updates: audit,
    });

    this.logger.log(
      `Bulk price update: ${updatedItems.length} items updated for ${this.label(target)}`,
    );

    return { updatedCount: updatedItems.length, items: updatedItems };
  }

  // ==================== ITEM ↔ MODIFIER GROUP LINKS (BE-43) ====================

  /**
   * Rewrite one item's attached modifier groups with `next(current)`, then
   * return the item and its groups resolved in order. No change, no write.
   */
  private async writeItemModifierGroups(
    businessId: string,
    itemId: string,
    userId: string,
    action: string,
    next: (current: string[], groups: ModifierGroup[]) => string[],
  ): Promise<{ item: MenuItem; modifierGroups: ModifierGroup[] }> {
    let ids: string[] = [];
    const out = await this.writeCatalog(businessId, ['items'], (draft) => {
      const index = draft.items.findIndex((i) => i.id === itemId);
      if (index === -1) {
        throw new NotFoundException(`Menu item with ID ${itemId} not found`);
      }
      const current = draft.items[index].modifierGroupIds ?? [];
      ids = next([...current], draft.modifierGroups);
      this.assertModifierGroupsExist(ids, draft.modifierGroups);
      const unchanged =
        ids.length === current.length &&
        ids.every((id, i) => id === current[i]);
      if (unchanged) return NO_CATALOG_CHANGE;
      draft.items[index] = {
        ...draft.items[index],
        modifierGroupIds: ids,
        updatedAt: new Date().toISOString(),
      };
    });
    if (out.written) {
      await this.auditLogService.create(
        businessId,
        userId,
        action,
        'menu_item_modifier_groups',
        null,
        { itemId, modifierGroupIds: ids },
      );
    }

    const item = findById(out.menu.items, itemId);
    return {
      item,
      modifierGroups: resolveItemModifierGroups(item, out.menu.modifierGroups),
    };
  }

  /** The item and its attached groups, resolved in order. */
  async getItemModifierGroups(
    businessId: string,
    itemId: string,
  ): Promise<{ item: MenuItem; modifierGroups: ModifierGroup[] }> {
    const menu = await this.getItemsByIds(businessId, [itemId]);
    const item = menu.items.find((i) => i.id === itemId);
    if (!item) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }
    return {
      item,
      modifierGroups: resolveItemModifierGroups(item, menu.modifierGroups),
    };
  }

  /** Replace the attached groups with this ordered list (empty = none). */
  async setItemModifierGroups(
    businessId: string,
    itemId: string,
    modifierGroupIds: string[],
    userId: string,
  ) {
    return this.writeItemModifierGroups(
      businessId,
      itemId,
      userId,
      'UPDATE',
      () => [...new Set(modifierGroupIds)],
    );
  }

  /**
   * Attach one group at `position` (0-based; absent or past the end =
   * append). Already attached: moved to `position`, or left where it is.
   */
  async attachItemModifierGroup(
    businessId: string,
    itemId: string,
    modifierGroupId: string,
    position: number | undefined,
    userId: string,
  ) {
    return this.writeItemModifierGroups(
      businessId,
      itemId,
      userId,
      'ATTACH',
      (current, groups) => {
        if (!groups.some((g) => g.id === modifierGroupId)) {
          throw new NotFoundException(
            `Modifier group with ID ${modifierGroupId} not found`,
          );
        }
        if (current.includes(modifierGroupId) && position === undefined) {
          return current;
        }
        const rest = current.filter((id) => id !== modifierGroupId);
        const at = Math.min(position ?? rest.length, rest.length);
        rest.splice(at, 0, modifierGroupId);
        return rest;
      },
    );
  }

  /** Detach one group. Not attached: no change. */
  async detachItemModifierGroup(
    businessId: string,
    itemId: string,
    modifierGroupId: string,
    userId: string,
  ) {
    return this.writeItemModifierGroups(
      businessId,
      itemId,
      userId,
      'DETACH',
      (current) => current.filter((id) => id !== modifierGroupId),
    );
  }

  // ==================== MODIFIER GROUP OPERATIONS ====================

  /**
   * Get all modifier groups
   */
  async getModifierGroups(businessId: string): Promise<ModifierGroup[]> {
    const menu = await this.getMenu(businessId);
    return menu.modifierGroups;
  }

  /**
   * Get modifier group by ID
   */
  async getModifierGroupById(
    businessId: string,
    groupId: string,
  ): Promise<ModifierGroup> {
    const menu = await this.getMenu(businessId);
    const group = menu.modifierGroups.find((g) => g.id === groupId);

    if (!group) {
      throw new NotFoundException(
        `Modifier group with ID ${groupId} not found`,
      );
    }

    return group;
  }

  /**
   * Create a new modifier group
   */
  async createModifierGroup(
    target: CatalogWriteOwner,
    dto: CreateModifierGroupDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ModifierGroup> {
    const { result: id, menu } = await this.writeCatalog(
      target,
      ['modifierGroups'],
      (draft) => {
        const now = new Date().toISOString();
        const options: ModifierGroupOption[] = reconcileGroupOptions(
          undefined,
          dto.options,
          menuOptionIds(draft.items, draft.modifierGroups),
        );
        const group: ModifierGroup = {
          id: uuidv4(),
          name: dto.name,
          required: dto.required ?? false,
          multiSelect: dto.multiSelect ?? false,
          ...(dto.minSelections != null && {
            minSelections: dto.minSelections,
          }),
          ...(dto.maxSelections != null && {
            maxSelections: dto.maxSelections,
          }),
          options,
          sortOrder: dto.sortOrder ?? draft.modifierGroups.length + 1,
          createdAt: now,
          updatedAt: now,
        };
        applyTranslations(group, dto.translations);
        assertModifierGroupRules(group);
        draft.modifierGroups.push(group);
        return group.id;
      },
    );
    const group = findById(menu.modifierGroups, id);
    await this.audit(
      target,
      userId,
      'CREATE',
      'modifier_group',
      null,
      { groupId: id, name: group.name },
      context,
    );

    this.logger.log(
      `Modifier group created: ${group.name} (${id}) for ${this.label(target)}`,
    );
    return group;
  }

  /**
   * Update a modifier group. `options` replaces the list: an option sent with
   * its id (or, failing that, its name) keeps that id (BE-04); an option left
   * out is removed; a new one gets a fresh id.
   */
  async updateModifierGroup(
    target: CatalogWriteOwner,
    groupId: string,
    dto: UpdateModifierGroupDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ModifierGroup> {
    const { menu } = await this.writeCatalog(
      target,
      ['modifierGroups'],
      (draft) => {
        const index = draft.modifierGroups.findIndex((g) => g.id === groupId);
        if (index === -1) {
          throw new NotFoundException(
            `Modifier group with ID ${groupId} not found`,
          );
        }
        // Existing option ids survive the edit (BE-04): re-minting them broke
        // every open cart, saved cart and queued offline order that held one.
        let options = draft.modifierGroups[index].options;
        if (dto.options) {
          options = reconcileGroupOptions(
            options,
            dto.options,
            menuOptionIds(draft.items, draft.modifierGroups, { groupId }),
          );
        }
        const updated: ModifierGroup = applyDiff(
          { ...draft.modifierGroups[index] },
          dto,
          [
            'name',
            'required',
            'multiSelect',
            'minSelections',
            'maxSelections',
            'sortOrder',
          ],
        );
        updated.options = options;
        applyTranslations(updated, dto.translations);
        updated.updatedAt = new Date().toISOString();
        assertModifierGroupRules(updated);
        draft.modifierGroups[index] = updated;
      },
      [{ kind: 'modifierGroup', id: groupId, version: dto.expectedVersion }],
    );
    await this.audit(
      target,
      userId,
      'UPDATE',
      'modifier_group',
      null,
      { groupId, updatedFields: editedFields(dto) },
      context,
    );

    return findById(menu.modifierGroups, groupId);
  }

  /**
   * Delete a modifier group. It is detached from every item that had it.
   */
  async deleteModifierGroup(
    target: CatalogWriteOwner,
    groupId: string,
    userId: string,
    context?: AuditContext,
  ): Promise<void> {
    const { result } = await this.writeCatalog(
      target,
      ['modifierGroups', 'items'],
      (draft) => {
        const group = findById(draft.modifierGroups, groupId);
        if (!group) {
          throw new NotFoundException(
            `Modifier group with ID ${groupId} not found`,
          );
        }
        const removedOptionIds = (group.options ?? []).map((o) => o.id);
        draft.modifierGroups = draft.modifierGroups.filter(
          (g) => g.id !== groupId,
        );
        const now = new Date().toISOString();
        let detached = 0;
        draft.items = draft.items.map((item) => {
          if (!item.modifierGroupIds?.includes(groupId)) return item;
          detached++;
          return {
            ...item,
            modifierGroupIds: item.modifierGroupIds.filter(
              (id) => id !== groupId,
            ),
            updatedAt: now,
          };
        });
        return { removedOptionIds, detached };
      },
    );
    // Its options' shared recipes go with it (an outlet's own group only:
    // outlets keep their recipes of a brand group's options).
    if (!isBrandOwner(target)) {
      await this.recipeService.deleteForOptions(
        target,
        result.removedOptionIds,
      );
    }
    await this.audit(
      target,
      userId,
      'DELETE',
      'modifier_group',
      null,
      { groupId, detachedFromItems: result.detached },
      context,
    );

    this.logger.log(
      `Modifier group deleted: ${groupId} for ${this.label(target)}`,
    );
  }

  /**
   * Publish menu (update version)
   */
  async publishMenu(businessId: string, userId: string): Promise<MenuResponse> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);

    const currentVersion = Number(menuRecord.menuVersion);
    const newVersion = Math.round((currentVersion + 0.1) * 10) / 10;

    await this.prisma.catalogHead.update({
      where: { id: menuRecord.id },
      data: {
        menuVersion: newVersion,
        lastPublished: new Date(),
      },
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'PUBLISH',
      'menu',
      null,
      {
        version: newVersion,
      },
    );

    this.logger.log(
      `Menu published: version ${newVersion} for business ${businessId}`,
    );

    this.eventEmitter.emit('menu.published', { businessId });

    return this.getMenu(businessId);
  }

  /**
   * Create categories (by name, reused case-insensitively when `reuse`) and
   * their items in ONE catalog write, then audit each created row. Used by
   * the template seed, the CSV import, the default categories and the
   * starter library (RX-71, `MenuStarterLibraryService`).
   */
  async createInOneWrite(
    businessId: string,
    userId: string,
    groups: {
      category: CreateCategoryDto;
      items: Omit<CreateMenuItemDto, 'categoryId'>[];
    }[],
    opts: {
      reuseByName: boolean;
      /**
       * RX-71: leave out items whose name the catalog (or this write) already
       * has, case-insensitively, decided under the catalog write lock so a
       * retried request adds nothing twice. A group left empty adds nothing.
       */
      skipExistingItemNames?: boolean;
    },
  ): Promise<{
    categories: MenuCategory[];
    items: MenuItem[];
    reused: number;
    skipped: number;
  }> {
    const businessType = await this.businessTypeOf(businessId);
    const prepared = new Map<object, PreparedItemFields>();
    for (const g of groups) {
      for (const item of g.items) {
        prepared.set(item, await this.prepareItemFields(businessId, item));
      }
    }
    let skippedOnly = 0;
    const { result, menu } = await this.writeCatalog(
      businessId,
      ['categories', 'items'],
      (draft) => {
        const byName = new Map(
          draft.categories.map((c) => [c.name.toLowerCase(), c]),
        );
        const categoryIds: string[] = [];
        const itemIds: string[] = [];
        const ingredients: {
          id: string;
          list: NonNullable<
            ReturnType<MenuService['applyItemFields']>['ingredients']
          >;
        }[] = [];
        let reused = 0;
        let skipped = 0;
        const taken = opts.skipExistingItemNames
          ? new Set(draft.items.map((i) => i.name.trim().toLowerCase()))
          : null;
        for (const g of groups) {
          const bodies = taken
            ? g.items.filter((body) => {
                const name = body.name.trim().toLowerCase();
                if (taken.has(name)) return false;
                taken.add(name);
                return true;
              })
            : g.items;
          skipped += g.items.length - bodies.length;
          if (taken && !bodies.length) continue;
          let category = opts.reuseByName
            ? byName.get(g.category.name.toLowerCase())
            : undefined;
          if (category) reused++;
          else {
            category = this.addCategory(
              draft,
              g.category,
              g.category.image,
              requiresKitchenByDefault(businessType, g.category.name),
            );
            byName.set(category.name.toLowerCase(), category);
            categoryIds.push(category.id);
          }
          for (const body of bodies) {
            const { item, ingredients: list } = this.addItem(
              draft,
              { ...body, categoryId: category.id },
              prepared.get(body) ?? {},
            );
            itemIds.push(item.id);
            if (list?.length) ingredients.push({ id: item.id, list });
          }
        }
        if (!categoryIds.length && !itemIds.length) {
          skippedOnly = skipped;
          return NO_CATALOG_CHANGE;
        }
        return { categoryIds, itemIds, ingredients, reused, skipped };
      },
    );
    if (!result) {
      return { categories: [], items: [], reused: 0, skipped: skippedOnly };
    }
    for (const r of result.ingredients) {
      await this.recipeService.saveLegacyIngredients(
        businessId,
        r.id,
        r.list,
        userId,
      );
    }
    const categories = result.categoryIds.map((id) =>
      findById(menu.categories, id),
    );
    const items = result.itemIds.map((id) => findById(menu.items, id));
    for (const c of categories) {
      await this.auditLogService.create(
        businessId,
        userId,
        'CREATE',
        'menu_category',
        null,
        { categoryId: c.id, name: c.name },
      );
    }
    for (const i of items) {
      await this.auditLogService.create(
        businessId,
        userId,
        'CREATE',
        'menu_item',
        null,
        { itemId: i.id, name: i.name },
      );
    }
    return {
      categories,
      items,
      reused: result.reused,
      skipped: result.skipped,
    };
  }

  /**
   * Seed a full menu from a template (categories + items), in one write.
   * Used by the onboarding wizard.
   */
  async seedTemplate(
    businessId: string,
    userId: string,
    template: string,
  ): Promise<{ categoriesCreated: number; itemsCreated: number }> {
    const tmpl = MENU_TEMPLATES[template];
    if (!tmpl) {
      throw new BadRequestException(
        `Unknown template "${template}". Available: ${Object.keys(MENU_TEMPLATES).join(', ')}`,
      );
    }

    const { categories, items } = await this.createInOneWrite(
      businessId,
      userId,
      tmpl.categories.map((cat) => ({
        category: { name: cat.name, description: cat.description },
        items: cat.items.map((item, index) => ({
          name: item.name,
          description: item.description,
          price: item.price,
          image: item.image,
          isAvailable: true,
          isVegetarian: item.isVegetarian,
          isVegan: item.isVegan,
          isGlutenFree: item.isGlutenFree,
          preparationTime: item.preparationTime,
          durationMinutes: item.durationMinutes,
          taxCode: item.taxCode,
          styleCode: item.variants?.styleCode,
          sortOrder: index,
        })),
      })),
      { reuseByName: false },
    );

    const variantsMade = await this.seedTemplateVariants(
      businessId,
      userId,
      tmpl.categories.flatMap((c) => c.items),
      items,
    );

    this.logger.log(
      `Seeded template "${template}" for business ${businessId}: ${categories.length} categories, ${items.length} items, ${variantsMade} variants`,
    );
    return {
      categoriesCreated: categories.length,
      itemsCreated: items.length,
    };
  }

  /**
   * QA ONB-2: a retail template's styles get their size × colour variants
   * from the RX-13 generator, one item at a time after the items exist (each
   * its own catalog write, so the codes are allocated under the write lock),
   * with a stock item per variant when Inventory is on. A style the
   * generator refuses (a SKU the business already uses) is logged and stays
   * a plain item: the template still seeds, and its variants can be made on
   * the item. Returns how many variants were made.
   */
  async seedTemplateVariants(
    businessId: string,
    userId: string,
    templateItems: readonly Pick<TemplateItem, 'name' | 'variants'>[],
    created: readonly MenuItem[],
  ): Promise<number> {
    const styles = templateItems.filter((t) => t.variants);
    if (!styles.length || !this.variantGenerator) return 0;
    const flags = await loadInventoryFlags(this.prisma, businessId);
    let made = 0;
    for (const t of styles) {
      const item = created.find((i) => i.name === t.name);
      if (!item || !t.variants) continue;
      try {
        const out = await this.variantGenerator.generate(
          businessId,
          item.id,
          {
            axes: t.variants.axes,
            barcode: 'internal',
            styleCode: t.variants.styleCode,
            ...(t.variants.mrp !== undefined && { mrp: t.variants.mrp }),
            ...(flags.enabled && { stockLink: true }),
          },
          userId,
        );
        made += out.addedIds.length;
      } catch (error) {
        this.logger.warn(
          `Template variants for item ${item.id} of business ${businessId} not made: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return made;
  }

  /**
   * Bulk import menu items from an array (CSV import from wizard), in one
   * write. Groups items by category name, creates categories as needed.
   */
  async bulkImportItems(
    businessId: string,
    userId: string,
    items: {
      name: string;
      price: number;
      category: string;
      description?: string;
      /** i18n PR 4: the sheet's `name_hi` / `name_mr` (… `description_*`) columns. */
      translations?: unknown;
    }[],
  ): Promise<{ categoriesCreated: number; itemsCreated: number }> {
    if (!items.length) {
      throw new BadRequestException('No items provided');
    }

    // Group items by category
    const grouped = new Map<string, typeof items>();
    for (const item of items) {
      const cat = item.category?.trim() || 'Uncategorized';
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(item);
    }

    const created = await this.createInOneWrite(
      businessId,
      userId,
      [...grouped].map(([categoryName, categoryItems]) => ({
        category: { name: categoryName },
        items: categoryItems.map(
          (item, index) =>
            ({
              name: item.name,
              description: item.description || '',
              price: item.price,
              isAvailable: true,
              sortOrder: index,
              ...(item.translations !== undefined && {
                translations: item.translations,
              }),
            }) as Omit<CreateMenuItemDto, 'categoryId'>,
        ),
      })),
      { reuseByName: true },
    );

    this.logger.log(
      `Bulk imported for business ${businessId}: ${created.categories.length} categories, ${created.items.length} items`,
    );
    return {
      categoriesCreated: created.categories.length,
      itemsCreated: created.items.length,
    };
  }

  /**
   * Seed default categories for a business (one write).
   */
  async seedDefaultCategories(
    businessId: string,
    userId: string,
  ): Promise<MenuCategory[]> {
    const existingMenu = await this.getMenu(businessId);

    // Don't seed if categories already exist
    if (existingMenu.categories.length > 0) {
      this.logger.log(
        `Business ${businessId} already has categories, skipping seed`,
      );
      return existingMenu.categories;
    }

    // Look up business type for context-appropriate categories
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    const businessType = (business?.type || 'restaurant').toLowerCase();

    const { categories } = await this.createInOneWrite(
      businessId,
      userId,
      getDefaultCategories(businessType).map((cat) => ({
        category: { name: cat.name, description: cat.description },
        items: [],
      })),
      { reuseByName: true },
    );

    this.logger.log(
      `Seeded ${categories.length} ${businessType} categories for business ${businessId}`,
    );
    return categories;
  }

  // ==================== GROUPS ====================

  async getGroups(businessId: string) {
    const menu = await this.getMenu(businessId);
    return { groups: menu.groups || [] };
  }

  /** Item ids of this menu, deduplicated, in the order given. */
  private knownItemIds(ids: readonly string[], items: readonly MenuItem[]) {
    const known = new Set(items.map((i) => i.id));
    return [...new Set(ids)].filter((id) => known.has(id));
  }

  async createGroup(
    target: CatalogWriteOwner,
    dto: CreateGroupDto,
    userId: string,
  ) {
    const { result: id, menu } = await this.writeCatalog(
      target,
      ['groups'],
      (draft) => {
        const groups: MenuGroup[] = (draft.groups ??= []);
        const now = new Date().toISOString();
        const group: MenuGroup = {
          id: uuidv4(),
          name: dto.name,
          ...(dto.description != null && { description: dto.description }),
          ...(dto.icon != null && { icon: dto.icon }),
          ...(dto.color != null && { color: dto.color }),
          itemIds: this.knownItemIds(dto.itemIds || [], draft.items),
          sortOrder: dto.sortOrder ?? groups.length,
          isActive: dto.isActive ?? true,
          createdAt: now,
          updatedAt: now,
        };
        groups.push(group);
        return group.id;
      },
    );
    const group = findById(menu.groups ?? [], id);
    await this.audit(target, userId, 'CREATE', 'menu_group', null, {
      groupId: id,
      name: group.name,
    });

    return group;
  }

  async updateGroup(
    target: CatalogWriteOwner,
    groupId: string,
    dto: UpdateGroupDto,
    userId: string,
  ) {
    const { menu } = await this.writeCatalog(
      target,
      ['groups'],
      (draft) => {
        const groups: MenuGroup[] = draft.groups ?? [];
        const index = groups.findIndex((g) => g.id === groupId);
        if (index === -1) throw new NotFoundException('Group not found');
        const updated = applyDiff({ ...groups[index] }, dto, [
          'name',
          'description',
          'icon',
          'color',
          'sortOrder',
          'isActive',
        ]);
        if (dto.itemIds !== undefined) {
          updated.itemIds = this.knownItemIds(dto.itemIds, draft.items);
        }
        updated.updatedAt = new Date().toISOString();
        groups[index] = updated;
      },
      [{ kind: 'group', id: groupId, version: dto.expectedVersion }],
    );
    await this.audit(target, userId, 'UPDATE', 'menu_group', null, {
      groupId,
      updatedFields: editedFields(dto),
    });

    return findById(menu.groups ?? [], groupId);
  }

  async deleteGroup(
    target: CatalogWriteOwner,
    groupId: string,
    userId: string,
  ) {
    await this.writeCatalog(target, ['groups', 'posLayout'], (draft) => {
      const groups: MenuGroup[] = draft.groups ?? [];
      const filtered = groups.filter((g) => g.id !== groupId);
      if (filtered.length === groups.length)
        throw new NotFoundException('Group not found');
      draft.groups = filtered;
      // Also remove from POS layout if present
      if (draft.posLayout) {
        draft.posLayout = {
          tabs: draft.posLayout.tabs.filter(
            (t) => !(t.type === 'group' && t.referenceId === groupId),
          ),
        };
      }
    });
    await this.audit(target, userId, 'DELETE', 'menu_group', null, { groupId });
  }

  // ==================== POS LAYOUT ====================

  async getPOSLayout(businessId: string) {
    const menu = await this.getMenu(businessId);
    return { posLayout: menu.posLayout || null };
  }

  /**
   * Save the POS tabs. A tab whose category or quick group no longer exists
   * is dropped (CAT-FR-36); only the known tab fields are stored.
   */
  async savePOSLayout(
    businessId: string,
    dto: SavePOSLayoutDto,
    userId: string,
  ) {
    const { result: posLayout } = await this.writeCatalog(
      businessId,
      ['posLayout'],
      (draft, ctx) => {
        // CAT-8b: an outlet may lay out its brand's categories and quick
        // groups too (those on its effective menu); the writer keeps those
        // tabs as brand rows.
        const categoryIds = new Set([
          ...draft.categories.map((c) => c.id),
          ...ctx.brandCategoryIds,
        ]);
        const groupIds = new Set([
          ...(draft.groups ?? []).map((g) => g.id),
          ...ctx.brandGroupIds,
        ]);
        const layout: POSLayout = {
          tabs: dto.tabs
            .filter((t) =>
              t.type === 'category'
                ? categoryIds.has(t.referenceId)
                : groupIds.has(t.referenceId),
            )
            .map((t) => ({
              id: t.id,
              type: t.type,
              referenceId: t.referenceId,
              sortOrder: t.sortOrder,
            })),
        };
        draft.posLayout = layout;
        return layout;
      },
    );
    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'pos_layout',
      null,
      { tabs: posLayout.tabs.length },
    );

    return posLayout;
  }

  // ==================== FAVORITES ====================

  /** The caller's favorites, oldest first; deleted items are left out. */
  async getFavorites(businessId: string, userId: string) {
    const [favorites, menu] = await Promise.all([
      this.prisma.staffFavorite.findMany({
        where: { businessId, userId },
        orderBy: { createdAt: 'asc' },
      }),
      this.getMenu(businessId),
    ]);
    const known = new Set(menu.items.map((i) => i.id));
    return {
      favorites: favorites
        .map((f) => f.menuItemId)
        .filter((id) => known.has(id)),
    };
  }

  /** 404 when the item isn't on this business's menu (CAT-32). */
  async addFavorite(businessId: string, userId: string, menuItemId: string) {
    await this.getItemById(businessId, menuItemId);
    const favorite = await this.prisma.staffFavorite.upsert({
      where: {
        userId_businessId_menuItemId: {
          userId,
          businessId,
          menuItemId,
        },
      },
      create: { userId, businessId, menuItemId },
      update: {},
    });
    return favorite;
  }

  async removeFavorite(businessId: string, userId: string, menuItemId: string) {
    await this.prisma.staffFavorite.deleteMany({
      where: { userId, businessId, menuItemId },
    });
  }
}

/** The body keys an edit changed (audit), without the concurrency token. */
function editedFields(dto: object): string[] {
  return Object.keys(dto).filter((k) => k !== 'expectedVersion');
}

/** An items page's filters: the search as an escaped ILIKE pattern, the rest as sent. */
function itemsPageFilters(
  categoryId: string | undefined,
  options: { q?: string; isAvailable?: boolean; stock?: 'out' } = {},
): {
  pattern?: string;
  categoryId?: string;
  isAvailable?: boolean;
  stock?: 'out';
} {
  const q = (options.q ?? '').trim();
  const filters = {
    pattern: q ? `%${escapeLike(q)}%` : undefined,
    categoryId: categoryId || undefined,
    isAvailable: options.isAvailable,
    stock: options.stock,
  };
  return Object.fromEntries(
    Object.entries(filters).filter(([, v]) => v !== undefined),
  );
}

/**
 * The write scope of an item edit: option lists, combos and (CQ-29) a style
 * code are checked against every item, so those edits plan from the whole
 * catalog; anything else from this item's rows.
 */
function itemEditScope(
  itemId: string,
  dto: UpdateMenuItemDto,
): CatalogWriteScope | undefined {
  if (dto.modifiers !== undefined || dto.comboComponents !== undefined) {
    return undefined;
  }
  return oneItemScopeUnlessStyle(itemId, dto);
}

/** The other live item whose barcode or SKU, or one of whose variants', is `code`. */
function codeOwner(
  items: readonly MenuItem[],
  selfId: string,
  code: string,
): MenuItem | undefined {
  return items.find(
    (other) =>
      other.id !== selfId &&
      (other.sku === code ||
        other.barcode === code ||
        (other.variants ?? []).some(
          (v) => v.sku === code || v.barcode === code,
        )),
  );
}

/** 409 `CATALOG_CODE_TAKEN`, naming the code and the item that has it. */
function codeTakenBy(
  field: 'barcode' | 'sku',
  code: string,
  item: string,
): ConflictException {
  return new ConflictException({
    code: 'CATALOG_CODE_TAKEN',
    message:
      field === 'barcode'
        ? `Barcode "${code}" is already used by "${item}"`
        : `SKU "${code}" is already used by "${item}"`,
    details: { field, codes: [code], code, item },
  });
}

/** RX-71: showing an item that still needs a price is refused (nothing written). */
function needsPriceError(itemIds: string[]): BadRequestException {
  return new BadRequestException({
    code: 'ITEM_NEEDS_PRICE',
    message:
      itemIds.length === 1
        ? 'Give this item a price before showing it on the till.'
        : 'Give these items a price before showing them on the till.',
    details: { itemIds },
  });
}

/**
 * An item with an edit's plain fields applied. RX-71 "needs a price":
 * showing it still unpriced is refused; giving it a price (without saying
 * anything about availability) shows it on the till.
 */
function editedItem(previous: MenuItem, dto: UpdateMenuItemDto): MenuItem {
  if (showsUnpriced(previous, dto)) throw needsPriceError([previous.id]);
  const updated = applyDiff({ ...previous }, dto, ITEM_PLAIN_FIELDS);
  if (pricedLeavesNeedsPrice(previous, dto)) updated.isAvailable = true;
  return updated;
}
