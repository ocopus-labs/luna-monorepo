import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  HttpCode,
  HttpStatus,
  Logger,
  UsePipes,
  ValidationPipe,
  BadRequestException,
  UseInterceptors,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { MenuService } from './menu.service';
import { MenuStarterLibraryService } from './menu-starter-library.service';
import {
  CreateMenuItemDto,
  UpdateMenuItemDto,
  BulkUpdatePricesDto,
  BulkAvailabilityDto,
  SetItemModifierGroupsDto,
  AttachItemModifierGroupDto,
  ListMenuItemsQueryDto,
  AddFavoriteDto,
  CreateCategoryDto,
  UpdateCategoryDto,
  ReorderCategoriesDto,
  CreateModifierGroupDto,
  UpdateModifierGroupDto,
  CreateGroupDto,
  UpdateGroupDto,
  SavePOSLayoutDto,
  MenuImportDto,
  SeedMenuTemplateDto,
  AddStarterItemsDto,
  StarterLibraryResultDto,
  CatalogMessageResponseDto,
  CategoriesMutationResponseDto,
  CategoryListResponseDto,
  CategoryMutationResponseDto,
  CategoryResponseDto,
  FavoriteAddResponseDto,
  FavoritesResponseDto,
  ItemModifierGroupsDto,
  ItemModifierGroupsResponseDto,
  MenuItemBulkResponseDto,
  MenuItemListResponseDto,
  MenuItemMutationResponseDto,
  MenuItemResponseDto,
  MenuPublishResponseDto,
  MenuResponseDto,
  MenuSeedResponseDto,
  ModifierGroupListResponseDto,
  MenuChangesQueryDto,
  MenuChangesResponseDto,
  ModifierGroupMutationResponseDto,
  ModifierGroupResponseDto,
  PosLayoutResponseDto,
  PosLayoutSaveResponseDto,
  QuickGroupListResponseDto,
  QuickGroupMutationResponseDto,
} from './dto';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  APP_VERSION_HEADER,
  maskVariantItem,
  menuForClient,
  menuForRole,
  menuItemForRole,
  menuProjection,
  withoutMenuCost,
  withoutMenuItemCost,
} from '@ocopus/domain';

/**
 * The catalog: categories, items, modifier groups, quick groups, POS layout.
 *
 * Catalog management is gated on `menu` **or** `services` (any-of, Q16): food
 * types use `menu`; `services` is the service verticals' slug (deferred at
 * launch). The routes the till needs to sell — the full menu, POS layout read,
 * barcode lookup and favorites — are not gated, so a business that switches
 * the catalog screens off still has a working POS. Public storefront menus are
 * served by the customer-order controllers and never pass this gate.
 *
 * Route order matters: the literal `items/bulk-*` routes are declared before
 * `items/:itemId`, which would otherwise swallow them (BE-17).
 */
@Controller('business/:businessId/menu')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class MenuController {
  private readonly logger = new Logger(MenuController.name);

  constructor(
    private menuService: MenuService,
    private starterLibrary: MenuStarterLibraryService,
  ) {}

  private static ctx(req: Request) {
    return { ipAddress: req.ip, userAgent: req.headers['user-agent'] };
  }

  // ==================== MENU (POS / storefront reads) ====================

  /**
   * Every member reads this (the till sells from it), and a device may keep
   * it (read-layer-brief §3), so it never carries cost: legacy
   * `ingredients[].costPerUnit` / `foodCost` an old stored item may still
   * hold are dropped for every role, and staff commission rules for every
   * role below manager (BE-READ-00, `menuForRole`). Recipes and food cost
   * have their own MANAGER+ routes. The same projection runs on every
   * response below that carries items (reads and writes alike).
   */
  @Get()
  @ApiOkResponse({ type: MenuResponseDto })
  async getMenu(
    @Param('businessId') businessId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Req() req: Request,
  ) {
    // CAT-9 (R10): a client below the variants wire gets items sold by
    // variant as unavailable, so it can't sell them at the item price.
    // RX-18: `projection` names that shape, so a device folding later deltas
    // into this copy refetches it whole when its own projection moved.
    const header = req.headers[APP_VERSION_HEADER];
    return {
      ...menuForClient(
        menuForRole(await this.menuService.getMenu(businessId), member?.role),
        header,
      ),
      projection: menuProjection(member?.role, header),
    };
  }

  /**
   * RX-17 (CAT-10a): the delta catalog sync. What changed since the
   * revision a device holds (`since`), with exactly the projection of
   * `GET …/menu` above (role, R10 masking for old wire levels), so the
   * applied result equals a fresh `GET …/menu` (`applyCatalogDelta`).
   * `full: true` = refetch the menu. Same access as `GET …/menu`.
   */
  @Get('changes')
  @ApiOkResponse({ type: MenuChangesResponseDto })
  async getMenuChanges(
    @Param('businessId') businessId: string,
    @Query() query: MenuChangesQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Req() req: Request,
  ) {
    const delta = await this.menuService.getCatalogChanges(
      businessId,
      query.since,
    );
    if (delta.full) return delta;
    const header = req.headers[APP_VERSION_HEADER];
    return {
      ...menuForClient(menuForRole(delta, member?.role), header),
      // RX-18: a device folds this only into a copy served the same way.
      projection: menuProjection(member?.role, header),
    };
  }

  @Post('publish')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuPublishResponseDto })
  async publishMenu(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const menu = await this.menuService.publishMenu(
      businessId,
      session.user.id,
    );
    return {
      message: 'Menu published successfully',
      menu: withoutMenuCost(menu),
    };
  }

  // ==================== CATEGORIES ====================

  @Get('categories')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: CategoryListResponseDto })
  async getCategories(@Param('businessId') businessId: string) {
    const categories = await this.menuService.getCategories(businessId);
    return { categories };
  }

  @Post('categories/reorder')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CategoriesMutationResponseDto })
  async reorderCategories(
    @Param('businessId') businessId: string,
    @Body() dto: ReorderCategoriesDto,
    @Session() session: UserSession,
  ) {
    const categories = await this.menuService.reorderCategories(
      businessId,
      dto.categoryIds,
      session.user.id,
    );
    return {
      message: 'Categories reordered successfully',
      categories,
    };
  }

  @Get('categories/:categoryId')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: CategoryResponseDto })
  async getCategoryById(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
  ) {
    const category = await this.menuService.getCategoryById(
      businessId,
      categoryId,
    );
    return { category };
  }

  @Post('categories')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiCreatedResponse({ type: CategoryMutationResponseDto })
  async createCategory(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCategoryDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const category = await this.menuService.createCategory(
      businessId,
      dto,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Category created successfully',
      category,
    };
  }

  @Patch('categories/:categoryId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CategoryMutationResponseDto })
  async updateCategory(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Body() dto: UpdateCategoryDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const category = await this.menuService.updateCategory(
      businessId,
      categoryId,
      dto,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Category updated successfully',
      category,
    };
  }

  @Delete('categories/:categoryId')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteCategory(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.menuService.deleteCategory(
      businessId,
      categoryId,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Category deleted successfully',
    };
  }

  // ==================== MODIFIER GROUPS ====================

  @Get('modifier-groups')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: ModifierGroupListResponseDto })
  async getModifierGroups(@Param('businessId') businessId: string) {
    const modifierGroups = await this.menuService.getModifierGroups(businessId);
    return { modifierGroups };
  }

  @Get('modifier-groups/:groupId')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: ModifierGroupResponseDto })
  async getModifierGroupById(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
  ) {
    const modifierGroup = await this.menuService.getModifierGroupById(
      businessId,
      groupId,
    );
    return { modifierGroup };
  }

  @Post('modifier-groups')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiCreatedResponse({ type: ModifierGroupMutationResponseDto })
  async createModifierGroup(
    @Param('businessId') businessId: string,
    @Body() dto: CreateModifierGroupDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const modifierGroup = await this.menuService.createModifierGroup(
      businessId,
      dto,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Modifier group created successfully',
      modifierGroup,
    };
  }

  @Patch('modifier-groups/:groupId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: ModifierGroupMutationResponseDto })
  async updateModifierGroup(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Body() dto: UpdateModifierGroupDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const modifierGroup = await this.menuService.updateModifierGroup(
      businessId,
      groupId,
      dto,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Modifier group updated successfully',
      modifierGroup,
    };
  }

  @Delete('modifier-groups/:groupId')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteModifierGroup(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.menuService.deleteModifierGroup(
      businessId,
      groupId,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Modifier group deleted successfully',
    };
  }

  // ==================== QUICK GROUPS ====================

  @Get('groups')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: QuickGroupListResponseDto })
  async getGroups(@Param('businessId') businessId: string) {
    return this.menuService.getGroups(businessId);
  }

  @Post('groups')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiCreatedResponse({ type: QuickGroupMutationResponseDto })
  async createGroup(
    @Param('businessId') businessId: string,
    @Body() dto: CreateGroupDto,
    @Session() session: UserSession,
  ) {
    const group = await this.menuService.createGroup(
      businessId,
      dto,
      session.user.id,
    );
    return { message: 'Group created successfully', group };
  }

  @Patch('groups/:groupId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: QuickGroupMutationResponseDto })
  async updateGroup(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Body() dto: UpdateGroupDto,
    @Session() session: UserSession,
  ) {
    const group = await this.menuService.updateGroup(
      businessId,
      groupId,
      dto,
      session.user.id,
    );
    return { message: 'Group updated successfully', group };
  }

  @Delete('groups/:groupId')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteGroup(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
  ) {
    await this.menuService.deleteGroup(businessId, groupId, session.user.id);
    return { message: 'Group deleted successfully' };
  }

  // ==================== POS LAYOUT ====================

  @Get('pos-layout')
  @ApiOkResponse({ type: PosLayoutResponseDto })
  async getPOSLayout(@Param('businessId') businessId: string) {
    return this.menuService.getPOSLayout(businessId);
  }

  @Put('pos-layout')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: PosLayoutSaveResponseDto })
  async savePOSLayout(
    @Param('businessId') businessId: string,
    @Body() dto: SavePOSLayoutDto,
    @Session() session: UserSession,
  ) {
    const layout = await this.menuService.savePOSLayout(
      businessId,
      dto,
      session.user.id,
    );
    return { message: 'POS layout saved successfully', layout };
  }

  // ==================== FAVORITES ====================

  @Get('favorites')
  @ApiOkResponse({ type: FavoritesResponseDto })
  async getFavorites(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.menuService.getFavorites(businessId, session.user.id);
  }

  @Post('favorites')
  @ApiCreatedResponse({ type: FavoriteAddResponseDto })
  async addFavorite(
    @Param('businessId') businessId: string,
    @Body() dto: AddFavoriteDto,
    @Session() session: UserSession,
  ) {
    const favorite = await this.menuService.addFavorite(
      businessId,
      session.user.id,
      dto.menuItemId,
    );
    return { message: 'Added to favorites', favorite };
  }

  @Delete('favorites/:menuItemId')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async removeFavorite(
    @Param('businessId') businessId: string,
    @Param('menuItemId') menuItemId: string,
    @Session() session: UserSession,
  ) {
    await this.menuService.removeFavorite(
      businessId,
      session.user.id,
      menuItemId,
    );
    return { message: 'Removed from favorites' };
  }

  // ==================== BARCODE LOOKUP ====================

  @Get('lookup')
  @ApiOkResponse({ type: MenuItemResponseDto })
  async lookupByBarcode(
    @Param('businessId') businessId: string,
    @Query('barcode') barcode: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
  ) {
    if (!barcode) {
      throw new BadRequestException('Barcode query parameter is required');
    }

    const item = await this.menuService.getItemByBarcode(businessId, barcode);
    // CAT-9: the legacy barcode route is an old till's: never a variant item.
    return { item: maskVariantItem(menuItemForRole(item, member?.role)) };
  }

  // ==================== ITEMS ====================

  @Get('items')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: MenuItemListResponseDto })
  async getItems(
    @Param('businessId') businessId: string,
    @Query() query: ListMenuItemsQueryDto,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Req() req: Request,
  ) {
    const list = await this.menuService.getItems(businessId, query.categoryId, {
      q: query.q,
      isAvailable: query.isAvailable,
      stock: query.stock,
      page: query.page,
      limit: query.limit,
      offset: query.offset,
    });
    return menuForClient(
      menuForRole(list, member?.role),
      req.headers[APP_VERSION_HEADER],
    );
  }

  @Post('items')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiCreatedResponse({ type: MenuItemMutationResponseDto })
  async createItem(
    @Param('businessId') businessId: string,
    @Body() dto: CreateMenuItemDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.menuService.createItem(
      businessId,
      dto,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Menu item created successfully',
      item: withoutMenuItemCost(item),
    };
  }

  // Literal `items/bulk-*` routes stay above `items/:itemId` (BE-17).

  @Post('items/bulk-availability')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuItemBulkResponseDto })
  async bulkUpdateAvailability(
    @Param('businessId') businessId: string,
    @Body() dto: BulkAvailabilityDto,
    @Session() session: UserSession,
  ) {
    const items = await this.menuService.bulkUpdateAvailability(
      businessId,
      dto.itemIds,
      dto.isAvailable,
      session.user.id,
    );
    return {
      message: `${items.length} item${items.length !== 1 ? 's' : ''} updated`,
      updatedCount: items.length,
      items: items.map((i) => withoutMenuItemCost(i)),
    };
  }

  @Patch('items/bulk-price')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuItemBulkResponseDto })
  async bulkUpdatePrices(
    @Param('businessId') businessId: string,
    @Body() dto: BulkUpdatePricesDto,
    @Session() session: UserSession,
  ) {
    const result = await this.menuService.bulkUpdatePrices(
      businessId,
      session.user.id,
      dto.updates,
    );
    return {
      message: `${result.updatedCount} item${result.updatedCount !== 1 ? 's' : ''} price updated successfully`,
      updatedCount: result.updatedCount,
      items: result.items.map((i) => withoutMenuItemCost(i)),
    };
  }

  @Get('items/:itemId')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: MenuItemResponseDto })
  async getItemById(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @CurrentBusinessUser() member: RequestBusinessUser,
    @Req() req: Request,
  ) {
    const item = await this.menuService.getItemById(businessId, itemId);
    return {
      item: menuForClient(
        { items: [menuItemForRole(item, member?.role)] },
        req.headers[APP_VERSION_HEADER],
      ).items[0],
    };
  }

  @Patch('items/:itemId')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async updateItem(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateMenuItemDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.menuService.updateItem(
      businessId,
      itemId,
      dto,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Menu item updated successfully',
      item: withoutMenuItemCost(item),
    };
  }

  @Delete('items/:itemId')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteItem(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.menuService.deleteItem(
      businessId,
      itemId,
      session.user.id,
      MenuController.ctx(req),
    );
    return {
      message: 'Menu item deleted successfully',
    };
  }

  @Post('items/:itemId/toggle-availability')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async toggleItemAvailability(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Session() session: UserSession,
  ) {
    const item = await this.menuService.toggleItemAvailability(
      businessId,
      itemId,
      session.user.id,
    );
    return {
      message: `Item is now ${item.isAvailable ? 'available' : 'unavailable'}`,
      item: withoutMenuItemCost(item),
    };
  }

  // ---- Item ↔ modifier-group links (BE-43) ----

  @Get('items/:itemId/modifier-groups')
  @RequireBusinessFeature('menu', 'services')
  @ApiOkResponse({ type: ItemModifierGroupsDto })
  async getItemModifierGroups(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
  ) {
    return this.menuService.getItemModifierGroups(businessId, itemId);
  }

  @Put('items/:itemId/modifier-groups')
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: ItemModifierGroupsResponseDto })
  async setItemModifierGroups(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: SetItemModifierGroupsDto,
    @Session() session: UserSession,
  ) {
    const result = await this.menuService.setItemModifierGroups(
      businessId,
      itemId,
      dto.modifierGroupIds,
      session.user.id,
    );
    return { message: 'Modifier groups updated', ...result };
  }

  @Post('items/:itemId/modifier-groups')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: ItemModifierGroupsResponseDto })
  async attachItemModifierGroup(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: AttachItemModifierGroupDto,
    @Session() session: UserSession,
  ) {
    const result = await this.menuService.attachItemModifierGroup(
      businessId,
      itemId,
      dto.modifierGroupId,
      dto.position,
      session.user.id,
    );
    return { message: 'Modifier group attached', ...result };
  }

  @Delete('items/:itemId/modifier-groups/:groupId')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: ItemModifierGroupsResponseDto })
  async detachItemModifierGroup(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
  ) {
    const result = await this.menuService.detachItemModifierGroup(
      businessId,
      itemId,
      groupId,
      session.user.id,
    );
    return { message: 'Modifier group detached', ...result };
  }

  // ==================== SEED / IMPORT ====================

  @Post('seed-categories')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: CategoriesMutationResponseDto })
  async seedDefaultCategories(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const categories = await this.menuService.seedDefaultCategories(
      businessId,
      session.user.id,
    );
    return {
      message: 'Default categories seeded successfully',
      categories,
    };
  }

  @Post('seed-template')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuSeedResponseDto })
  async seedTemplate(
    @Param('businessId') businessId: string,
    @Body() body: SeedMenuTemplateDto,
    @Session() session: UserSession,
  ) {
    const result = await this.menuService.seedTemplate(
      businessId,
      session.user.id,
      body.template,
    );
    return {
      message: `Template "${body.template}" seeded successfully`,
      ...result,
    };
  }

  /**
   * RX-71 (K6): add picked starter-library items (ids + optional prices).
   * HSN and GST come from `@ocopus/domain`, never the body; unpriced items
   * are created at ₹0 and hidden until priced.
   */
  @Post('starter-library')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: StarterLibraryResultDto })
  async addStarterItems(
    @Param('businessId') businessId: string,
    @Body() body: AddStarterItemsDto,
    @Session() session: UserSession,
  ): Promise<StarterLibraryResultDto> {
    const result = await this.starterLibrary.add(
      businessId,
      session.user.id,
      body.items,
    );
    return {
      message: `Added ${result.itemsCreated} items from the starter library`,
      ...result,
    };
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @RequireBusinessFeature('menu', 'services')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  @ApiOkResponse({ type: MenuSeedResponseDto })
  async bulkImport(
    @Param('businessId') businessId: string,
    @Body() body: MenuImportDto,
    @Session() session: UserSession,
  ) {
    const result = await this.menuService.bulkImportItems(
      businessId,
      session.user.id,
      body.items,
    );
    return {
      message: `Imported ${result.itemsCreated} items successfully`,
      ...result,
    };
  }
}
