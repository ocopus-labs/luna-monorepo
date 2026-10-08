import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import {
  ITEM_PLAIN_FIELDS,
  applyDiff,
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
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CloudinaryService } from 'src/lib/common/upload/cloudinary.service';
import {
  CreateMenuItemDto,
  UpdateMenuItemDto,
  CreateCategoryDto,
  UpdateCategoryDto,
  CreateModifierGroupDto,
  UpdateModifierGroupDto,
  MenuItemIngredientDto,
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
  MenuItemIngredient,
  ComboComponent,
  POSLayout,
} from './interfaces';
import { InventoryService } from '../inventory/inventory.service';
import type { LinkedMenuItem } from '../inventory/interfaces';
import { AuditLogService } from 'src/lib/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MENU_TEMPLATES } from './config/menu-templates';
import { getDefaultCategories } from './config/default-categories';

@Injectable()
export class MenuService {
  private readonly logger = new Logger(MenuService.name);

  constructor(
    private prisma: PrismaService,
    private cloudinaryService: CloudinaryService,
    private inventoryService: InventoryService,
    private readonly auditLogService: AuditLogService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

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
   * Resolve ingredient DTOs into full MenuItemIngredient objects
   */
  private async resolveIngredients(
    businessId: string,
    ingredientDtos: MenuItemIngredientDto[],
  ): Promise<{ ingredients: MenuItemIngredient[]; foodCost: number }> {
    if (ingredientDtos.length === 0) {
      return { ingredients: [], foodCost: 0 };
    }

    // Batch fetch all inventory items at once (fixes N+1 query)
    const inventoryIds = ingredientDtos.map((d) => d.inventoryItemId);
    const inventoryItems = await this.prisma.inventoryItem.findMany({
      where: { id: { in: inventoryIds }, restaurantId: businessId },
    });
    const inventoryMap = new Map(inventoryItems.map((i) => [i.id, i]));

    const ingredients: MenuItemIngredient[] = [];
    let foodCost = 0;

    for (const dto of ingredientDtos) {
      const invItem = inventoryMap.get(dto.inventoryItemId);

      if (!invItem) {
        throw new BadRequestException(
          `Inventory item "${dto.inventoryItemId}" not found`,
        );
      }

      if (!invItem.isActive) {
        throw new BadRequestException(
          `Inventory item "${invItem.name}" is inactive and cannot be linked`,
        );
      }

      const costPerUnit = Number(invItem.costPerUnit);
      ingredients.push({
        inventoryItemId: invItem.id,
        inventoryItemName: invItem.name,
        quantityUsed: dto.quantityUsed,
        unit: dto.unit,
        costPerUnit,
      });

      foodCost += dto.quantityUsed * costPerUnit;
    }

    return { ingredients, foodCost: Math.round(foodCost * 100) / 100 };
  }

  /**
   * Sync the linkedMenuItems reverse-index on inventory items
   * Batch-fetches all affected items, processes in memory, batch-updates in a transaction
   */
  private async syncLinkedMenuItems(
    businessId: string,
    menuItemId: string,
    menuItemName: string,
    newIngredients: MenuItemIngredient[],
    oldIngredients: MenuItemIngredient[],
  ): Promise<void> {
    const oldIds = new Set(oldIngredients.map((i) => i.inventoryItemId));
    const newIds = new Set(newIngredients.map((i) => i.inventoryItemId));

    // Single query: fetch ALL affected inventory items at once
    const allAffectedIds = [...new Set([...oldIds, ...newIds])];
    if (allAffectedIds.length === 0) return;

    try {
      const inventoryItems = await this.prisma.inventoryItem.findMany({
        where: { id: { in: allAffectedIds }, restaurantId: businessId },
      });
      const itemMap = new Map(inventoryItems.map((i) => [i.id, i]));

      // Process updates in memory
      const updates: { id: string; linkedMenuItems: object[] }[] = [];

      // Handle removed ingredients
      for (const invId of [...oldIds].filter((id) => !newIds.has(id))) {
        const invItem = itemMap.get(invId);
        if (!invItem) continue;
        const linked = (invItem.linkedMenuItems ||
          []) as unknown as LinkedMenuItem[];
        updates.push({
          id: invId,
          linkedMenuItems: linked.filter((l) => l.menuItemId !== menuItemId),
        });
      }

      // Handle added/updated ingredients
      for (const ingredient of newIngredients) {
        const invItem = itemMap.get(ingredient.inventoryItemId);
        if (!invItem) continue;
        const linked = (invItem.linkedMenuItems ||
          []) as unknown as LinkedMenuItem[];
        const filtered = linked.filter((l) => l.menuItemId !== menuItemId);
        filtered.push({
          menuItemId,
          itemName: menuItemName,
          quantityUsed: ingredient.quantityUsed,
          unit: ingredient.unit,
        });
        updates.push({
          id: ingredient.inventoryItemId,
          linkedMenuItems: filtered as object[],
        });
      }

      // Single transaction for all updates
      if (updates.length > 0) {
        await this.prisma.$transaction(
          updates.map((u) =>
            this.prisma.inventoryItem.update({
              where: { id: u.id },
              data: { linkedMenuItems: u.linkedMenuItems },
            }),
          ),
        );
      }
    } catch (err) {
      this.logger.warn(
        `Failed to sync linkedMenuItems for menu item ${menuItemId}: ${err}`,
      );
    }
  }

  /**
   * Get full menu for a business
   */
  async getMenu(businessId: string): Promise<MenuResponse> {
    const menuRecord = await this.prisma.menuItem.findFirst({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'asc' },
    });

    if (!menuRecord) {
      return {
        categories: [],
        items: [],
        modifierGroups: [],
        totalCategories: 0,
        totalItems: 0,
        totalModifierGroups: 0,
        menuVersion: 1.0,
        lastPublished: undefined,
      };
    }

    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];
    const groups = menuData?.groups || [];
    const posLayout = menuData?.posLayout || undefined;

    return {
      categories,
      items,
      modifierGroups,
      groups,
      posLayout,
      totalCategories: categories.length,
      totalItems: items.length,
      totalModifierGroups: modifierGroups.length,
      menuVersion: Number(menuRecord.menuVersion),
      lastPublished: menuRecord.lastPublished?.toISOString(),
    };
  }

  /**
   * Get or create menu record for a business
   */
  private async getOrCreateMenuRecord(businessId: string) {
    let menuRecord = await this.prisma.menuItem.findFirst({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'asc' },
    });

    if (!menuRecord) {
      menuRecord = await this.prisma.menuItem.create({
        data: {
          restaurantId: businessId,
          categories: {
            categories: [],
            items: [],
            modifierGroups: [],
            groups: [],
          },
          menuVersion: 1.0,
        },
      });
    }

    return menuRecord;
  }

  /**
   * Save a partial update to the menu JSON blob.
   *
   * The blob holds several independent sections (categories, items,
   * modifierGroups, groups, posLayout). Callers only pass the sections they
   * changed; this merges them over the *currently stored* blob so sections the
   * caller didn't touch (e.g. `groups` / `posLayout` on an item edit) are never
   * dropped (CAT-01). Keys whose value is `undefined` are ignored rather than
   * clearing the stored section.
   *
   * The read and write run in one interactive transaction behind a row lock,
   * so the merge sees the latest committed blob and two concurrent writers of
   * *different* sections can't erase each other. Remaining risk (CAT-04): the
   * callers still compute their section from a read taken before this lock, so
   * two concurrent edits of the *same* section are last-writer-wins.
   */
  private async saveMenuData(
    menuId: string,
    patch: Partial<MenuData>,
  ): Promise<void> {
    const changes = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as Partial<MenuData>;

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "menu_items" WHERE "id" = $1 FOR UPDATE`,
        menuId,
      );
      const current = await tx.menuItem.findUnique({
        where: { id: menuId },
        select: { categories: true },
      });
      if (!current) {
        throw new NotFoundException('Menu not found');
      }
      const stored = (current.categories ?? {}) as unknown as Partial<MenuData>;

      await tx.menuItem.update({
        where: { id: menuId },
        data: {
          categories: { ...stored, ...changes } as object,
        },
      });
    });
  }

  // ==================== CATEGORY OPERATIONS ====================

  /**
   * Get all categories
   */
  async getCategories(businessId: string): Promise<MenuCategory[]> {
    const menu = await this.getMenu(businessId);
    return menu.categories;
  }

  /**
   * Get category by ID
   */
  async getCategoryById(
    businessId: string,
    categoryId: string,
  ): Promise<MenuCategory> {
    const menu = await this.getMenu(businessId);
    const category = menu.categories.find((c) => c.id === categoryId);

    if (!category) {
      throw new NotFoundException(`Category with ID ${categoryId} not found`);
    }

    return category;
  }

  /**
   * Create a new category
   */
  async createCategory(
    businessId: string,
    dto: CreateCategoryDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<MenuCategory> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];

    // Process image (upload to Cloudinary if base64)
    const imageUrl = await this.processImage(dto.image);

    const now = new Date().toISOString();
    const newCategory: MenuCategory = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      image: imageUrl,
      sortOrder: dto.sortOrder ?? categories.length + 1,
      isActive: dto.isActive ?? true,
      requiresKitchen: dto.requiresKitchen ?? true,
      createdAt: now,
      updatedAt: now,
    };

    categories.push(newCategory);

    await this.saveMenuData(menuRecord.id, { categories });
    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'menu_category',
      null,
      { categoryId: newCategory.id, name: newCategory.name },
      context,
    );

    this.logger.log(
      `Category created: ${newCategory.name} (${newCategory.id}) for business ${businessId}`,
    );
    return newCategory;
  }

  /**
   * Update a category. A diff: `null` clears `description` / `image`.
   */
  async updateCategory(
    businessId: string,
    categoryId: string,
    dto: UpdateCategoryDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<MenuCategory> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];

    const categoryIndex = categories.findIndex((c) => c.id === categoryId);
    if (categoryIndex === -1) {
      throw new NotFoundException(`Category with ID ${categoryId} not found`);
    }

    const updatedCategory: MenuCategory = applyDiff(
      { ...categories[categoryIndex] },
      dto,
      ['name', 'description', 'sortOrder', 'isActive', 'requiresKitchen'],
    );
    if (dto.image === null) {
      delete updatedCategory.image;
    } else if (dto.image !== undefined) {
      updatedCategory.image = await this.processImage(dto.image);
    }
    updatedCategory.updatedAt = new Date().toISOString();

    categories[categoryIndex] = updatedCategory;

    await this.saveMenuData(menuRecord.id, { categories });
    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'menu_category',
      null,
      { categoryId, updatedFields: Object.keys(dto) },
      context,
    );

    return updatedCategory;
  }

  /**
   * Delete a category. Refused while it has items; its POS tabs go with it.
   */
  async deleteCategory(
    businessId: string,
    categoryId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];

    const categoryIndex = categories.findIndex((c) => c.id === categoryId);
    if (categoryIndex === -1) {
      throw new NotFoundException(`Category with ID ${categoryId} not found`);
    }

    // Check if category has items
    const categoryItems = items.filter((i) => i.categoryId === categoryId);
    if (categoryItems.length > 0) {
      throw new BadRequestException(
        `Cannot delete category with ${categoryItems.length} items. Move or delete items first.`,
      );
    }

    const filteredCategories = categories.filter((c) => c.id !== categoryId);
    const posLayout = menuData?.posLayout
      ? {
          tabs: menuData.posLayout.tabs.filter(
            (t) => !(t.type === 'category' && t.referenceId === categoryId),
          ),
        }
      : undefined;

    await this.saveMenuData(menuRecord.id, {
      categories: filteredCategories,
      posLayout,
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'menu_category',
      null,
      { categoryId },
      context,
    );

    this.logger.log(
      `Category deleted: ${categoryId} for business ${businessId}`,
    );
  }

  /**
   * Reorder categories. The listed ids come first, in order; categories left
   * out keep their relative order after them (a partial list used to delete
   * every unlisted category). An unknown id is a 400.
   */
  async reorderCategories(
    businessId: string,
    categoryIds: string[],
    userId: string,
  ): Promise<MenuCategory[]> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];

    const byId = new Map(categories.map((c) => [c.id, c]));
    const unknown = categoryIds.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Categories not found: ${unknown.join(', ')}`,
      );
    }
    const listed = new Set(categoryIds);
    const rest = [...categories]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((c) => !listed.has(c.id));

    const now = new Date().toISOString();
    const reorderedCategories = [
      ...categoryIds.map((id) => byId.get(id)),
      ...rest,
    ].map((category, index) => ({
      ...category,
      sortOrder: index + 1,
      updatedAt: now,
    }));

    await this.saveMenuData(menuRecord.id, {
      categories: reorderedCategories,
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'REORDER',
      'menu_categories',
      null,
      { categoryIds },
    );

    return reorderedCategories;
  }

  // ==================== MENU ITEM OPERATIONS ====================

  /**
   * One page of items, searched, filtered, sorted and counted in Postgres
   * (GAPS-17): the menu lives in one JSON row, so the query unnests
   * `categories->'items'` of this business's row and never loads other pages
   * into memory. `q` matches name, description or barcode (case-insensitive,
   * literal); order is the item `sortOrder`, then stored order.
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

    const conditions: Prisma.Sql[] = [];
    const q = options?.q?.trim();
    if (q) {
      const pattern = `%${escapeLike(q)}%`;
      conditions.push(
        Prisma.sql`(t.elem->>'name' ILIKE ${pattern} OR t.elem->>'description' ILIKE ${pattern} OR t.elem->>'barcode' ILIKE ${pattern})`,
      );
    }
    if (categoryId) {
      conditions.push(Prisma.sql`t.elem->>'categoryId' = ${categoryId}`);
    }
    if (options?.isAvailable === true) {
      conditions.push(
        Prisma.sql`(t.elem->'isAvailable') IS DISTINCT FROM 'false'::jsonb`,
      );
    } else if (options?.isAvailable === false) {
      conditions.push(Prisma.sql`(t.elem->'isAvailable') = 'false'::jsonb`);
    }
    const filter = conditions.length
      ? Prisma.sql`AND ${Prisma.join(conditions, ' AND ')}`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<
      { total: number; items: MenuItem[] | null }[]
    >(Prisma.sql`
      WITH menu AS (
        SELECT "categories" FROM "menu_items"
        WHERE "restaurant_id" = ${businessId}
        ORDER BY "created_at" ASC
        LIMIT 1
      ),
      matched AS (
        SELECT t.elem, t.ord,
          CASE WHEN jsonb_typeof(t.elem->'sortOrder') = 'number'
            THEN (t.elem->>'sortOrder')::numeric ELSE 0 END AS sort
        FROM menu
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(menu."categories"->'items') = 'array'
            THEN menu."categories"->'items' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS t(elem, ord)
        WHERE jsonb_typeof(t.elem) = 'object' ${filter}
      ),
      paged AS (
        SELECT elem, sort, ord FROM matched
        ORDER BY sort, ord
        LIMIT ${limit} OFFSET ${offset}
      )
      SELECT
        (SELECT count(*) FROM matched)::int AS total,
        COALESCE(
          (SELECT jsonb_agg(elem ORDER BY sort, ord) FROM paged),
          '[]'::jsonb
        ) AS items
    `);

    const items = rows[0]?.items ?? [];
    const total = Number(rows[0]?.total ?? 0);
    return {
      items,
      total,
      limit,
      offset,
      page,
      hasMore: offset + items.length < total,
    };
  }

  /**
   * Get item by ID
   */
  async getItemById(businessId: string, itemId: string): Promise<MenuItem> {
    const menu = await this.getMenu(businessId);
    const item = menu.items.find((i) => i.id === itemId);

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
    const menu = await this.getMenu(businessId);
    const item = menu.items.find((i) => i.barcode === barcode);

    if (!item) {
      throw new NotFoundException(
        `Menu item with barcode ${barcode} not found`,
      );
    }

    return item;
  }

  /**
   * Resolve the item fields that aren't plain copies (image, modifiers,
   * attached groups, combo components, ingredients) and check the references
   * a body carries: everything named must belong to this business's menu or
   * roster, and a barcode must be unique in the business. Mutates `item`.
   */
  private async resolveItemFields(
    businessId: string,
    item: MenuItem,
    dto: MenuItemOptionalFieldsDto,
    menu: {
      items: MenuItem[];
      modifierGroups: ModifierGroup[];
      previous?: MenuItem;
    },
  ): Promise<{ ingredientsChanged: boolean }> {
    const target = item as unknown as Record<string, unknown>;

    if (dto.image === null) {
      delete item.image;
    } else if (dto.image !== undefined) {
      item.image = await this.processImage(dto.image);
    }

    if (dto.modifiers === null) {
      delete item.modifiers;
    } else if (dto.modifiers !== undefined) {
      // Existing option ids survive the edit (BE-04).
      item.modifiers = reconcileItemModifiers(
        menu.previous?.modifiers,
        dto.modifiers,
        menuOptionIds(menu.items, menu.modifierGroups, { itemId: item.id }),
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

    let ingredientsChanged = false;
    if (
      dto.ingredients === null ||
      (dto.ingredients !== undefined && dto.ingredients.length === 0)
    ) {
      ingredientsChanged = !!menu.previous?.ingredients?.length;
      delete target.ingredients;
      delete target.foodCost;
    } else if (dto.ingredients !== undefined) {
      const resolved = await this.resolveIngredients(
        businessId,
        dto.ingredients,
      );
      item.ingredients = resolved.ingredients;
      item.foodCost = resolved.foodCost;
      ingredientsChanged = true;
    }

    // CAT-33: one barcode per business. Only checked when the body sets one,
    // so a duplicate already in the data doesn't block unrelated edits.
    if (dto.barcode && item.barcode) {
      const clash = menu.items.find(
        (other) => other.id !== item.id && other.barcode === item.barcode,
      );
      if (clash) {
        throw new ConflictException(
          `Barcode "${item.barcode}" is already used by "${clash.name}"`,
        );
      }
    }

    if (dto.eligibleStaffIds?.length) {
      const found = await this.prisma.businessUser.findMany({
        where: {
          restaurantId: businessId,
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
          restaurantId: businessId,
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

    return { ingredientsChanged };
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

  /**
   * Create a new menu item. Every field the update accepts is stored here too
   * (BE-18): the plain fields come from one list, the rest are resolved.
   */
  async createItem(
    businessId: string,
    dto: CreateMenuItemDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<MenuItem> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    // Validate category exists
    const categoryExists = categories.some((c) => c.id === dto.categoryId);
    if (!categoryExists) {
      throw new BadRequestException(
        `Category with ID ${dto.categoryId} not found`,
      );
    }

    const now = new Date().toISOString();
    const categoryItems = items.filter((i) => i.categoryId === dto.categoryId);

    const newItem = applyDiff(
      {
        id: uuidv4(),
        createdAt: now,
        updatedAt: now,
      } as MenuItem,
      dto,
      ITEM_PLAIN_FIELDS,
    );
    newItem.isAvailable ??= true;
    newItem.sortOrder ??= categoryItems.length + 1;

    await this.resolveItemFields(businessId, newItem, dto, {
      items,
      modifierGroups,
    });

    items.push(newItem);

    await this.saveMenuData(menuRecord.id, { items });

    // Sync reverse-index on inventory items
    if (newItem.ingredients?.length) {
      await this.syncLinkedMenuItems(
        businessId,
        newItem.id,
        newItem.name,
        newItem.ingredients,
        [],
      );
    }

    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'menu_item',
      null,
      { itemId: newItem.id, name: newItem.name },
      context,
    );

    this.logger.log(
      `Menu item created: ${newItem.name} (${newItem.id}) for business ${businessId}`,
    );
    return newItem;
  }

  /**
   * Update a menu item. A diff: absent keys are unchanged, `null` clears an
   * optional field (it is removed from the item). Only the known item fields
   * are copied, so a body can't overwrite `id` or the timestamps.
   */
  async updateItem(
    businessId: string,
    itemId: string,
    dto: UpdateMenuItemDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<MenuItem> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const itemIndex = items.findIndex((i) => i.id === itemId);
    if (itemIndex === -1) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }

    // If changing category, validate new category exists
    if (dto.categoryId) {
      const categoryExists = categories.some((c) => c.id === dto.categoryId);
      if (!categoryExists) {
        throw new BadRequestException(
          `Category with ID ${dto.categoryId} not found`,
        );
      }
    }

    const previous = items[itemIndex];
    const updatedItem = applyDiff({ ...previous }, dto, ITEM_PLAIN_FIELDS);
    const { ingredientsChanged } = await this.resolveItemFields(
      businessId,
      updatedItem,
      dto,
      { items, modifierGroups, previous },
    );
    updatedItem.updatedAt = new Date().toISOString();

    items[itemIndex] = updatedItem;

    await this.saveMenuData(menuRecord.id, { items });

    // Sync reverse-index on inventory items if ingredients changed
    if (ingredientsChanged) {
      await this.syncLinkedMenuItems(
        businessId,
        itemId,
        updatedItem.name,
        updatedItem.ingredients ?? [],
        previous.ingredients ?? [],
      );
    }

    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'menu_item',
      null,
      { itemId, updatedFields: Object.keys(dto) },
      context,
    );

    return updatedItem;
  }

  /**
   * Delete a menu item. It leaves the quick groups that held it and every
   * staff member's favorites (CAT-32).
   */
  async deleteItem(
    businessId: string,
    itemId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    let items = menuData?.items || [];

    const itemIndex = items.findIndex((i) => i.id === itemId);
    if (itemIndex === -1) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }

    const deletedItem = items[itemIndex];

    // Clean up reverse-index on inventory items
    if (deletedItem.ingredients?.length) {
      await this.syncLinkedMenuItems(
        businessId,
        itemId,
        deletedItem.name,
        [],
        deletedItem.ingredients,
      );
    }

    items = items.filter((i) => i.id !== itemId);
    const now = new Date().toISOString();
    const groups = menuData?.groups?.map((g) =>
      g.itemIds?.includes(itemId)
        ? {
            ...g,
            itemIds: g.itemIds.filter((id) => id !== itemId),
            updatedAt: now,
          }
        : g,
    );

    await this.saveMenuData(menuRecord.id, { items, groups });
    await this.prisma.staffFavorite.deleteMany({
      where: { restaurantId: businessId, menuItemId: itemId },
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'menu_item',
      null,
      { itemId },
      context,
    );

    this.logger.log(`Menu item deleted: ${itemId} for business ${businessId}`);
  }

  /**
   * Toggle item availability
   */
  async toggleItemAvailability(
    businessId: string,
    itemId: string,
    userId: string,
  ): Promise<MenuItem> {
    const item = await this.getItemById(businessId, itemId);
    return this.updateItem(
      businessId,
      itemId,
      { isAvailable: !item.isAvailable },
      userId,
    );
  }

  /**
   * Bulk update item availability. Every id must be an item of this menu
   * (404 naming the missing ones, nothing written).
   */
  async bulkUpdateAvailability(
    businessId: string,
    itemIds: string[],
    isAvailable: boolean,
    userId: string,
  ): Promise<MenuItem[]> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const items = menuData?.items || [];

    const known = new Set(items.map((i) => i.id));
    const missingIds = itemIds.filter((id) => !known.has(id));
    if (missingIds.length > 0) {
      throw new NotFoundException(
        `Menu items not found: ${missingIds.join(', ')}`,
      );
    }

    const wanted = new Set(itemIds);
    const updatedItems: MenuItem[] = [];
    const now = new Date().toISOString();

    for (const item of items) {
      if (wanted.has(item.id)) {
        item.isAvailable = isAvailable;
        item.updatedAt = now;
        updatedItems.push(item);
      }
    }

    await this.saveMenuData(menuRecord.id, { items });
    await this.auditLogService.create(
      businessId,
      userId,
      'BULK_UPDATE',
      'menu_items',
      null,
      {
        itemIds,
        isAvailable,
      },
    );

    return updatedItems;
  }

  /**
   * Bulk update item prices. Prices arrive validated (finite, ≥ 0, two
   * decimals); every id must be an item of this menu and appear once.
   */
  async bulkUpdatePrices(
    businessId: string,
    userId: string,
    updates: { itemId: string; newPrice: number }[],
  ): Promise<{ updatedCount: number; items: MenuItem[] }> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const items = menuData?.items || [];

    const updateMap = new Map(updates.map((u) => [u.itemId, u.newPrice]));
    if (updateMap.size !== updates.length) {
      throw new BadRequestException('Each item can appear only once');
    }

    // Validate all itemIds exist
    const known = new Set(items.map((i) => i.id));
    const missingIds = updates
      .map((u) => u.itemId)
      .filter((id) => !known.has(id));

    if (missingIds.length > 0) {
      throw new NotFoundException(
        `Menu items not found: ${missingIds.join(', ')}`,
      );
    }

    // Apply price updates
    const now = new Date().toISOString();
    const updatedItems: MenuItem[] = [];
    const audit: { itemId: string; oldPrice: number; newPrice: number }[] = [];

    for (const item of items) {
      const newPrice = updateMap.get(item.id);
      if (newPrice === undefined) continue;
      audit.push({ itemId: item.id, oldPrice: item.price, newPrice });
      item.price = newPrice;
      item.updatedAt = now;
      updatedItems.push(item);
    }

    await this.saveMenuData(menuRecord.id, { items });

    await this.auditLogService.create(
      businessId,
      userId,
      'BULK_UPDATE',
      'menu_items',
      null,
      {
        action: 'bulk_price_update',
        updatedCount: updatedItems.length,
        updates: audit,
      },
    );

    this.logger.log(
      `Bulk price update: ${updatedItems.length} items updated for business ${businessId}`,
    );

    return { updatedCount: updatedItems.length, items: updatedItems };
  }

  // ==================== ITEM ↔ MODIFIER GROUP LINKS (BE-43) ====================

  /**
   * Rewrite one item's attached modifier groups with `next(current)`, then
   * return the item and its groups resolved in order.
   */
  private async writeItemModifierGroups(
    businessId: string,
    itemId: string,
    userId: string,
    action: string,
    next: (current: string[], groups: ModifierGroup[]) => string[],
  ): Promise<{ item: MenuItem; modifierGroups: ModifierGroup[] }> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const itemIndex = items.findIndex((i) => i.id === itemId);
    if (itemIndex === -1) {
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    }

    const current = items[itemIndex].modifierGroupIds ?? [];
    const ids = next([...current], modifierGroups);
    this.assertModifierGroupsExist(ids, modifierGroups);

    const unchanged =
      ids.length === current.length && ids.every((id, i) => id === current[i]);
    if (!unchanged) {
      items[itemIndex] = {
        ...items[itemIndex],
        modifierGroupIds: ids,
        updatedAt: new Date().toISOString(),
      };
      await this.saveMenuData(menuRecord.id, { items });
      await this.auditLogService.create(
        businessId,
        userId,
        action,
        'menu_item_modifier_groups',
        null,
        { itemId, modifierGroupIds: ids },
      );
    }

    const item = items[itemIndex];
    return {
      item,
      modifierGroups: resolveItemModifierGroups(item, modifierGroups),
    };
  }

  /** The item and its attached groups, resolved in order. */
  async getItemModifierGroups(
    businessId: string,
    itemId: string,
  ): Promise<{ item: MenuItem; modifierGroups: ModifierGroup[] }> {
    const menu = await this.getMenu(businessId);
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
    businessId: string,
    dto: CreateModifierGroupDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<ModifierGroup> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const now = new Date().toISOString();

    const options: ModifierGroupOption[] = reconcileGroupOptions(
      undefined,
      dto.options,
      menuOptionIds(items, modifierGroups),
    );

    const newGroup: ModifierGroup = {
      id: uuidv4(),
      name: dto.name,
      required: dto.required ?? false,
      multiSelect: dto.multiSelect ?? false,
      ...(dto.minSelections != null && { minSelections: dto.minSelections }),
      ...(dto.maxSelections != null && { maxSelections: dto.maxSelections }),
      options,
      sortOrder: dto.sortOrder ?? modifierGroups.length + 1,
      createdAt: now,
      updatedAt: now,
    };
    assertModifierGroupRules(newGroup);

    modifierGroups.push(newGroup);

    await this.saveMenuData(menuRecord.id, { modifierGroups });
    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'modifier_group',
      null,
      { groupId: newGroup.id, name: newGroup.name },
      context,
    );

    this.logger.log(
      `Modifier group created: ${newGroup.name} (${newGroup.id}) for business ${businessId}`,
    );
    return newGroup;
  }

  /**
   * Update a modifier group. `options` replaces the list: an option sent with
   * its id (or, failing that, its name) keeps that id (BE-04); an option left
   * out is removed; a new one gets a fresh id.
   */
  async updateModifierGroup(
    businessId: string,
    groupId: string,
    dto: UpdateModifierGroupDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<ModifierGroup> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const groupIndex = modifierGroups.findIndex((g) => g.id === groupId);
    if (groupIndex === -1) {
      throw new NotFoundException(
        `Modifier group with ID ${groupId} not found`,
      );
    }

    // Existing option ids survive the edit (BE-04): re-minting them broke
    // every open cart, saved cart and queued offline order that held one.
    let options = modifierGroups[groupIndex].options;
    if (dto.options) {
      options = reconcileGroupOptions(
        options,
        dto.options,
        menuOptionIds(items, modifierGroups, { groupId }),
      );
    }

    const updatedGroup: ModifierGroup = applyDiff(
      { ...modifierGroups[groupIndex] },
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
    updatedGroup.options = options;
    updatedGroup.updatedAt = new Date().toISOString();
    assertModifierGroupRules(updatedGroup);

    modifierGroups[groupIndex] = updatedGroup;

    await this.saveMenuData(menuRecord.id, { modifierGroups });
    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'modifier_group',
      null,
      { groupId, updatedFields: Object.keys(dto) },
      context,
    );

    return updatedGroup;
  }

  /**
   * Delete a modifier group. It is detached from every item that had it.
   */
  async deleteModifierGroup(
    businessId: string,
    groupId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const items = menuData?.items || [];
    let modifierGroups = menuData?.modifierGroups || [];

    const groupIndex = modifierGroups.findIndex((g) => g.id === groupId);
    if (groupIndex === -1) {
      throw new NotFoundException(
        `Modifier group with ID ${groupId} not found`,
      );
    }

    modifierGroups = modifierGroups.filter((g) => g.id !== groupId);
    const now = new Date().toISOString();
    let detached = 0;
    const nextItems = items.map((item) => {
      if (!item.modifierGroupIds?.includes(groupId)) return item;
      detached++;
      return {
        ...item,
        modifierGroupIds: item.modifierGroupIds.filter((id) => id !== groupId),
        updatedAt: now,
      };
    });

    await this.saveMenuData(menuRecord.id, {
      modifierGroups,
      ...(detached > 0 && { items: nextItems }),
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'modifier_group',
      null,
      { groupId, detachedFromItems: detached },
      context,
    );

    this.logger.log(
      `Modifier group deleted: ${groupId} for business ${businessId}`,
    );
  }

  /**
   * Publish menu (update version)
   */
  async publishMenu(businessId: string, userId: string): Promise<MenuResponse> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);

    const currentVersion = Number(menuRecord.menuVersion);
    const newVersion = Math.round((currentVersion + 0.1) * 10) / 10;

    await this.prisma.menuItem.update({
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
   * Seed a full menu from a template (categories + items).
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

    let categoriesCreated = 0;
    let itemsCreated = 0;

    for (const cat of tmpl.categories) {
      const category = await this.createCategory(
        businessId,
        { name: cat.name, description: cat.description },
        userId,
      );
      categoriesCreated++;

      for (const [index, item] of cat.items.entries()) {
        await this.createItem(
          businessId,
          {
            name: item.name,
            description: item.description,
            price: item.price,
            image: item.image,
            categoryId: category.id,
            isAvailable: true,
            isVegetarian: item.isVegetarian,
            isVegan: item.isVegan,
            isGlutenFree: item.isGlutenFree,
            preparationTime: item.preparationTime,
            durationMinutes: item.durationMinutes,
            sortOrder: index,
          } as CreateMenuItemDto,
          userId,
        );
        itemsCreated++;
      }
    }

    this.logger.log(
      `Seeded template "${template}" for business ${businessId}: ${categoriesCreated} categories, ${itemsCreated} items`,
    );
    return { categoriesCreated, itemsCreated };
  }

  /**
   * Bulk import menu items from an array (CSV import from wizard).
   * Groups items by category name, creates categories as needed.
   */
  async bulkImportItems(
    businessId: string,
    userId: string,
    items: {
      name: string;
      price: number;
      category: string;
      description?: string;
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

    let categoriesCreated = 0;
    let itemsCreated = 0;

    // Get existing categories
    const menu = await this.getMenu(businessId);
    const existingCategories = new Map(
      menu.categories.map((c) => [c.name.toLowerCase(), c]),
    );

    for (const [categoryName, categoryItems] of grouped) {
      let category = existingCategories.get(categoryName.toLowerCase());
      if (!category) {
        category = await this.createCategory(
          businessId,
          { name: categoryName },
          userId,
        );
        categoriesCreated++;
      }

      for (const [index, item] of categoryItems.entries()) {
        await this.createItem(
          businessId,
          {
            name: item.name,
            description: item.description || '',
            price: item.price,
            categoryId: category.id,
            isAvailable: true,
            sortOrder: index,
          } as CreateMenuItemDto,
          userId,
        );
        itemsCreated++;
      }
    }

    this.logger.log(
      `Bulk imported for business ${businessId}: ${categoriesCreated} categories, ${itemsCreated} items`,
    );
    return { categoriesCreated, itemsCreated };
  }

  /**
   * Seed default categories for a business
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
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    const businessType = (business?.type || 'restaurant').toLowerCase();

    const defaultCategories = getDefaultCategories(businessType);

    const createdCategories: MenuCategory[] = [];

    for (const cat of defaultCategories) {
      const category = await this.createCategory(
        businessId,
        { name: cat.name, description: cat.description },
        userId,
      );
      createdCategories.push(category);
    }

    this.logger.log(
      `Seeded ${createdCategories.length} ${businessType} categories for business ${businessId}`,
    );
    return createdCategories;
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

  async createGroup(businessId: string, dto: CreateGroupDto, userId: string) {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const groups: MenuGroup[] = menuData?.groups || [];

    const now = new Date().toISOString();
    const group: MenuGroup = {
      id: uuidv4(),
      name: dto.name,
      ...(dto.description != null && { description: dto.description }),
      ...(dto.icon != null && { icon: dto.icon }),
      ...(dto.color != null && { color: dto.color }),
      itemIds: this.knownItemIds(dto.itemIds || [], menuData?.items || []),
      sortOrder: dto.sortOrder ?? groups.length,
      isActive: dto.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    groups.push(group);

    await this.saveMenuData(menuRecord.id, { groups });
    await this.auditLogService.create(
      businessId,
      userId,
      'CREATE',
      'menu_group',
      null,
      { groupId: group.id, name: group.name },
    );

    return group;
  }

  async updateGroup(
    businessId: string,
    groupId: string,
    dto: UpdateGroupDto,
    userId: string,
  ) {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const groups: MenuGroup[] = menuData?.groups || [];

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
      updated.itemIds = this.knownItemIds(dto.itemIds, menuData?.items || []);
    }
    updated.updatedAt = new Date().toISOString();
    groups[index] = updated;

    await this.saveMenuData(menuRecord.id, { groups });
    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'menu_group',
      null,
      { groupId, updatedFields: Object.keys(dto) },
    );

    return groups[index];
  }

  async deleteGroup(businessId: string, groupId: string, userId: string) {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const groups: MenuGroup[] = menuData?.groups || [];

    const filtered = groups.filter((g) => g.id !== groupId);
    if (filtered.length === groups.length)
      throw new NotFoundException('Group not found');

    // Also remove from POS layout if present
    let posLayout = menuData.posLayout;
    if (posLayout) {
      posLayout = {
        tabs: posLayout.tabs.filter(
          (t) => !(t.type === 'group' && t.referenceId === groupId),
        ),
      };
    }

    await this.saveMenuData(menuRecord.id, { groups: filtered, posLayout });
    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'menu_group',
      null,
      { groupId },
    );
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
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categoryIds = new Set((menuData?.categories || []).map((c) => c.id));
    const groupIds = new Set((menuData?.groups || []).map((g) => g.id));

    const posLayout: POSLayout = {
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

    await this.saveMenuData(menuRecord.id, { posLayout });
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
        where: { restaurantId: businessId, userId },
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
        userId_restaurantId_menuItemId: {
          userId,
          restaurantId: businessId,
          menuItemId,
        },
      },
      create: { userId, restaurantId: businessId, menuItemId },
      update: {},
    });
    return favorite;
  }

  async removeFavorite(businessId: string, userId: string, menuItemId: string) {
    await this.prisma.staffFavorite.deleteMany({
      where: { userId, restaurantId: businessId, menuItemId },
    });
  }
}
