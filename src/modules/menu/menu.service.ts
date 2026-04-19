import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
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
  POSLayout,
} from './interfaces';
import { InventoryService } from '../inventory/inventory.service';
import type { LinkedMenuItem } from '../inventory/interfaces';
import { AuditLogService } from 'src/lib/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MENU_TEMPLATES } from './config/menu-templates';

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

    // If it's a base64 data URL, upload to Cloudinary
    if (imageData.startsWith('data:')) {
      try {
        const uploadResult = await this.cloudinaryService.uploadImage(
          imageData,
          'menu-items',
        );
        return uploadResult.url;
      } catch (error) {
        this.logger.error('Failed to upload menu item image:', error);
        throw new BadRequestException('Failed to upload image');
      }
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
          linkedMenuItems: linked.filter(
            (l) => l.menuItemId !== menuItemId,
          ) as object[],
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
   * Save menu data
   */
  private async saveMenuData(
    menuId: string,
    menuData: MenuData,
  ): Promise<void> {
    await this.prisma.menuItem.update({
      where: { id: menuId },
      data: {
        categories: menuData as object,
      },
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
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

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

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });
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
   * Update a category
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
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const categoryIndex = categories.findIndex((c) => c.id === categoryId);
    if (categoryIndex === -1) {
      throw new NotFoundException(`Category with ID ${categoryId} not found`);
    }

    // Process image (upload to Cloudinary if base64)
    const imageUrl =
      dto.image !== undefined
        ? await this.processImage(dto.image)
        : categories[categoryIndex].image;

    const updatedCategory: MenuCategory = {
      ...categories[categoryIndex],
      ...dto,
      image: imageUrl,
      updatedAt: new Date().toISOString(),
    };

    categories[categoryIndex] = updatedCategory;

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });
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
   * Delete a category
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
    const modifierGroups = menuData?.modifierGroups || [];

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

    await this.saveMenuData(menuRecord.id, {
      categories: filteredCategories,
      items,
      modifierGroups,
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
   * Reorder categories
   */
  async reorderCategories(
    businessId: string,
    categoryIds: string[],
    userId: string,
  ): Promise<MenuCategory[]> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    // Reorder based on provided IDs
    const reorderedCategories = categoryIds
      .map((id, index) => {
        const category = categories.find((c) => c.id === id);
        if (category) {
          return {
            ...category,
            sortOrder: index + 1,
            updatedAt: new Date().toISOString(),
          };
        }
        return null;
      })
      .filter((c): c is MenuCategory => c !== null);

    await this.saveMenuData(menuRecord.id, {
      categories: reorderedCategories,
      items,
      modifierGroups,
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'REORDER',
      'menu_categories',
      null,
      {},
    );

    return reorderedCategories;
  }

  // ==================== MENU ITEM OPERATIONS ====================

  /**
   * Get all items
   */
  async getItems(
    businessId: string,
    categoryId?: string,
    options?: { limit?: number; offset?: number },
  ): Promise<{ items: MenuItem[]; total: number }> {
    const menu = await this.getMenu(businessId);
    let items = menu.items;

    if (categoryId) {
      items = items.filter((i) => i.categoryId === categoryId);
    }

    items = items.sort((a, b) => a.sortOrder - b.sortOrder);
    const total = items.length;

    if (options?.offset !== undefined) {
      items = items.slice(options.offset);
    }
    if (options?.limit !== undefined) {
      items = items.slice(0, options.limit);
    }

    return { items, total };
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
   * Create a new menu item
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

    // Process image (upload to Cloudinary if base64)
    const imageUrl = await this.processImage(dto.image);

    // Resolve ingredients if provided
    let resolvedIngredients: MenuItemIngredient[] | undefined;
    let foodCost: number | undefined;
    if (dto.ingredients?.length) {
      const resolved = await this.resolveIngredients(
        businessId,
        dto.ingredients,
      );
      resolvedIngredients = resolved.ingredients;
      foodCost = resolved.foodCost;
    }

    const now = new Date().toISOString();
    const categoryItems = items.filter((i) => i.categoryId === dto.categoryId);

    const newItem: MenuItem = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      price: dto.price,
      image: imageUrl,
      categoryId: dto.categoryId,
      isAvailable: dto.isAvailable ?? true,
      isVegetarian: dto.isVegetarian,
      isVegan: dto.isVegan,
      isGlutenFree: dto.isGlutenFree,
      requiresKitchen: dto.requiresKitchen,
      preparationTime: dto.preparationTime,
      sortOrder: dto.sortOrder ?? categoryItems.length + 1,
      modifiers: dto.modifiers,
      ingredients: resolvedIngredients,
      foodCost,
      createdAt: now,
      updatedAt: now,
    };

    items.push(newItem);

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });

    // Sync reverse-index on inventory items
    if (resolvedIngredients?.length) {
      await this.syncLinkedMenuItems(
        businessId,
        newItem.id,
        newItem.name,
        resolvedIngredients,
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
   * Update a menu item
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

    // Process image (upload to Cloudinary if base64)
    const imageUrl =
      dto.image !== undefined
        ? await this.processImage(dto.image)
        : items[itemIndex].image;

    // Resolve ingredients if provided
    const oldIngredients = items[itemIndex].ingredients || [];
    let resolvedIngredients: MenuItemIngredient[] | undefined;
    let foodCost: number | undefined;
    if (dto.ingredients !== undefined) {
      if (dto.ingredients.length > 0) {
        const resolved = await this.resolveIngredients(
          businessId,
          dto.ingredients,
        );
        resolvedIngredients = resolved.ingredients;
        foodCost = resolved.foodCost;
      } else {
        // Explicitly clearing ingredients
        resolvedIngredients = [];
        foodCost = 0;
      }
    }

    const updatedItem: MenuItem = {
      ...items[itemIndex],
      ...dto,
      image: imageUrl,
      ...(resolvedIngredients !== undefined && {
        ingredients: resolvedIngredients,
      }),
      ...(foodCost !== undefined && { foodCost }),
      updatedAt: new Date().toISOString(),
    };

    items[itemIndex] = updatedItem;

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });

    // Sync reverse-index on inventory items if ingredients changed
    if (resolvedIngredients !== undefined) {
      await this.syncLinkedMenuItems(
        businessId,
        itemId,
        updatedItem.name,
        resolvedIngredients,
        oldIngredients,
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
   * Delete a menu item
   */
  async deleteItem(
    businessId: string,
    itemId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    let items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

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

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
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
   * Bulk update item availability
   */
  async bulkUpdateAvailability(
    businessId: string,
    itemIds: string[],
    isAvailable: boolean,
    userId: string,
  ): Promise<MenuItem[]> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const updatedItems: MenuItem[] = [];
    const now = new Date().toISOString();

    for (const item of items) {
      if (itemIds.includes(item.id)) {
        item.isAvailable = isAvailable;
        item.updatedAt = now;
        updatedItems.push(item);
      }
    }

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });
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
   * Bulk update item prices
   */
  async bulkUpdatePrices(
    businessId: string,
    userId: string,
    updates: { itemId: string; newPrice: number }[],
  ): Promise<{ updatedCount: number }> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    // Validate all itemIds exist
    const updateMap = new Map(updates.map((u) => [u.itemId, u.newPrice]));
    const missingIds = updates
      .map((u) => u.itemId)
      .filter((id) => !items.some((item) => item.id === id));

    if (missingIds.length > 0) {
      throw new NotFoundException(
        `Menu items not found: ${missingIds.join(', ')}`,
      );
    }

    // Apply price updates
    const now = new Date().toISOString();
    let updatedCount = 0;

    for (const item of items) {
      if (updateMap.has(item.id)) {
        item.price = updateMap.get(item.id)!;
        item.updatedAt = now;
        updatedCount++;
      }
    }

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });

    await this.auditLogService.create(
      businessId,
      userId,
      'BULK_UPDATE',
      'menu_items',
      null,
      {
        action: 'bulk_price_update',
        updatedCount,
        updates: updates.map((u) => ({
          itemId: u.itemId,
          newPrice: u.newPrice,
        })),
      },
    );

    this.logger.log(
      `Bulk price update: ${updatedCount} items updated for business ${businessId}`,
    );

    return { updatedCount };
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
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const now = new Date().toISOString();

    const options: ModifierGroupOption[] = dto.options.map((opt, index) => ({
      id: uuidv4(),
      name: opt.name,
      price: opt.price,
      isDefault: opt.isDefault,
      sortOrder: opt.sortOrder ?? index + 1,
    }));

    const newGroup: ModifierGroup = {
      id: uuidv4(),
      name: dto.name,
      required: dto.required ?? false,
      multiSelect: dto.multiSelect ?? false,
      minSelections: dto.minSelections,
      maxSelections: dto.maxSelections,
      options,
      sortOrder: dto.sortOrder ?? modifierGroups.length + 1,
      createdAt: now,
      updatedAt: now,
    };

    modifierGroups.push(newGroup);

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });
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
   * Update a modifier group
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
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    const modifierGroups = menuData?.modifierGroups || [];

    const groupIndex = modifierGroups.findIndex((g) => g.id === groupId);
    if (groupIndex === -1) {
      throw new NotFoundException(
        `Modifier group with ID ${groupId} not found`,
      );
    }

    let options = modifierGroups[groupIndex].options;
    if (dto.options) {
      options = dto.options.map((opt, index) => ({
        id: uuidv4(),
        name: opt.name,
        price: opt.price,
        isDefault: opt.isDefault,
        sortOrder: opt.sortOrder ?? index + 1,
      }));
    }

    const updatedGroup: ModifierGroup = {
      ...modifierGroups[groupIndex],
      ...dto,
      options,
      updatedAt: new Date().toISOString(),
    };

    modifierGroups[groupIndex] = updatedGroup;

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });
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
   * Delete a modifier group
   */
  async deleteModifierGroup(
    businessId: string,
    groupId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const categories = menuData?.categories || [];
    const items = menuData?.items || [];
    let modifierGroups = menuData?.modifierGroups || [];

    const groupIndex = modifierGroups.findIndex((g) => g.id === groupId);
    if (groupIndex === -1) {
      throw new NotFoundException(
        `Modifier group with ID ${groupId} not found`,
      );
    }

    modifierGroups = modifierGroups.filter((g) => g.id !== groupId);

    await this.saveMenuData(menuRecord.id, {
      categories,
      items,
      modifierGroups,
    });
    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'modifier_group',
      null,
      { groupId },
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

    const categoryMap: Record<string, { name: string; description: string }[]> =
      {
        restaurant: [
          {
            name: 'Appetizers',
            description: 'Start your meal with these delicious appetizers',
          },
          { name: 'Main Course', description: 'Hearty main dishes' },
          { name: 'Beverages', description: 'Refreshing drinks' },
          { name: 'Desserts', description: 'Sweet treats to end your meal' },
          { name: 'Sides', description: 'Perfect accompaniments' },
        ],
        cafe: [
          {
            name: 'Hot Drinks',
            description: 'Coffee, tea, and other hot beverages',
          },
          {
            name: 'Cold Drinks',
            description: 'Iced coffees, smoothies, and cold beverages',
          },
          { name: 'Pastries', description: 'Fresh baked goods and pastries' },
          { name: 'Sandwiches', description: 'Light meals and sandwiches' },
          { name: 'Snacks', description: 'Quick bites and light snacks' },
        ],
        bar: [
          { name: 'Cocktails', description: 'Signature and classic cocktails' },
          { name: 'Beer', description: 'Draft and bottled beers' },
          { name: 'Wine', description: 'Red, white, and sparkling wines' },
          { name: 'Spirits', description: 'Premium spirits and liquors' },
          { name: 'Bar Snacks', description: 'Appetizers and bar bites' },
        ],
        salon: [
          {
            name: 'Haircuts',
            description: 'Hair cutting and styling services',
          },
          { name: 'Coloring', description: 'Hair coloring and highlights' },
          { name: 'Treatments', description: 'Hair and scalp treatments' },
          {
            name: 'Styling',
            description: 'Blowouts and special occasion styling',
          },
          { name: 'Products', description: 'Retail hair care products' },
        ],
        gym: [
          { name: 'Memberships', description: 'Gym membership plans' },
          {
            name: 'Personal Training',
            description: 'One-on-one training sessions',
          },
          { name: 'Group Classes', description: 'Fitness group classes' },
          {
            name: 'Supplements',
            description: 'Nutrition and supplement products',
          },
          { name: 'Merchandise', description: 'Gym apparel and accessories' },
        ],
        retail: [
          {
            name: 'New Arrivals',
            description: 'Latest products and new stock',
          },
          { name: 'Best Sellers', description: 'Top-selling products' },
          { name: 'Sale', description: 'Discounted items on sale' },
          { name: 'Accessories', description: 'Add-on accessories and extras' },
          { name: 'Gift Cards', description: 'Gift cards and vouchers' },
        ],
        clinic: [
          {
            name: 'Consultations',
            description: 'Medical consultations and check-ups',
          },
          {
            name: 'Treatments',
            description: 'Medical treatments and procedures',
          },
          { name: 'Lab Tests', description: 'Diagnostic and laboratory tests' },
          { name: 'Medications', description: 'Prescribed medications' },
          {
            name: 'Wellness',
            description: 'Preventive care and wellness packages',
          },
        ],
        hotel: [
          { name: 'Room Service', description: 'In-room dining menu' },
          { name: 'Breakfast', description: 'Morning breakfast options' },
          { name: 'Lunch & Dinner', description: 'Main dining courses' },
          { name: 'Beverages', description: 'Drinks and refreshments' },
          { name: 'Mini Bar', description: 'In-room mini bar selections' },
        ],
        spa: [
          { name: 'Massages', description: 'Massage therapy services' },
          { name: 'Facials', description: 'Facial treatments and skincare' },
          {
            name: 'Body Treatments',
            description: 'Body wraps, scrubs, and treatments',
          },
          { name: 'Packages', description: 'Spa day packages and combos' },
          { name: 'Products', description: 'Skincare and wellness products' },
        ],
      };

    const defaultCategories =
      categoryMap[businessType] || categoryMap['restaurant'];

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

  async createGroup(businessId: string, dto: CreateGroupDto, userId: string) {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const groups: MenuGroup[] = menuData.groups || [];

    const now = new Date().toISOString();
    const group: MenuGroup = {
      id: uuidv4(),
      name: dto.name,
      description: dto.description,
      icon: dto.icon,
      color: dto.color,
      itemIds: dto.itemIds || [],
      sortOrder: dto.sortOrder ?? groups.length,
      isActive: dto.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    groups.push(group);

    await this.prisma.menuItem.update({
      where: { id: menuRecord.id },
      data: { categories: { ...menuData, groups } as any },
    });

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
    const groups: MenuGroup[] = menuData.groups || [];

    const index = groups.findIndex((g) => g.id === groupId);
    if (index === -1) throw new NotFoundException('Group not found');

    groups[index] = {
      ...groups[index],
      ...dto,
      updatedAt: new Date().toISOString(),
    };

    await this.prisma.menuItem.update({
      where: { id: menuRecord.id },
      data: { categories: { ...menuData, groups } as any },
    });

    return groups[index];
  }

  async deleteGroup(businessId: string, groupId: string, userId: string) {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;
    const groups: MenuGroup[] = menuData.groups || [];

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

    await this.prisma.menuItem.update({
      where: { id: menuRecord.id },
      data: { categories: { ...menuData, groups: filtered, posLayout } as any },
    });
  }

  // ==================== POS LAYOUT ====================

  async getPOSLayout(businessId: string) {
    const menu = await this.getMenu(businessId);
    return { posLayout: menu.posLayout || null };
  }

  async savePOSLayout(
    businessId: string,
    dto: SavePOSLayoutDto,
    userId: string,
  ) {
    const menuRecord = await this.getOrCreateMenuRecord(businessId);
    const menuData = menuRecord.categories as unknown as MenuData;

    const posLayout: POSLayout = { tabs: dto.tabs };

    await this.prisma.menuItem.update({
      where: { id: menuRecord.id },
      data: { categories: { ...menuData, posLayout } as any },
    });

    return posLayout;
  }

  // ==================== FAVORITES ====================

  async getFavorites(businessId: string, userId: string) {
    const favorites = await this.prisma.staffFavorite.findMany({
      where: { restaurantId: businessId, userId },
      orderBy: { createdAt: 'asc' },
    });
    return { favorites: favorites.map((f) => f.menuItemId) };
  }

  async addFavorite(businessId: string, userId: string, menuItemId: string) {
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
