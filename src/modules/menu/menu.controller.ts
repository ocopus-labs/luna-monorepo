import {
  Controller,
  Get,
  Post,
  Patch,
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
  NotFoundException,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { MenuService } from './menu.service';
import {
  CreateMenuItemDto,
  UpdateMenuItemDto,
  BulkUpdatePricesDto,
  CreateCategoryDto,
  UpdateCategoryDto,
  ReorderCategoriesDto,
  CreateModifierGroupDto,
  UpdateModifierGroupDto,
  CreateGroupDto,
  UpdateGroupDto,
  SavePOSLayoutDto,
} from './dto';
import {
  BusinessRoles,
  HttpCacheTTL,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { Put } from '@nestjs/common';

@Controller('business/:businessId/menu')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
export class MenuController {
  private readonly logger = new Logger(MenuController.name);

  constructor(private menuService: MenuService) {}

  // ==================== MENU ====================

  @Get()
  async getMenu(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const menu = await this.menuService.getMenu(businessId);
    return menu;
  }

  @Post('publish')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async publishMenu(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const menu = await this.menuService.publishMenu(
      businessId,
      session.user.id,
    );
    return {
      message: 'Menu published successfully',
      menu,
    };
  }

  // ==================== CATEGORIES ====================

  @Get('categories')
  async getCategories(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const categories = await this.menuService.getCategories(businessId);
    return { categories };
  }

  @Get('categories/:categoryId')
  @HttpCacheTTL(60)
  async getCategoryById(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Session() session: UserSession,
  ) {
    const category = await this.menuService.getCategoryById(
      businessId,
      categoryId,
    );
    return { category };
  }

  @Post('categories')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async createCategory(
    @Param('businessId') businessId: string,
    @Body() dto: CreateCategoryDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const category = await this.menuService.createCategory(
      businessId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Category created successfully',
      category,
    };
  }

  @Patch('categories/:categoryId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateCategory(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Body() dto: UpdateCategoryDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const category = await this.menuService.updateCategory(
      businessId,
      categoryId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Category updated successfully',
      category,
    };
  }

  @Delete('categories/:categoryId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async deleteCategory(
    @Param('businessId') businessId: string,
    @Param('categoryId') categoryId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    await this.menuService.deleteCategory(
      businessId,
      categoryId,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Category deleted successfully',
    };
  }

  @Post('categories/reorder')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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

  // ==================== MODIFIER GROUPS ====================

  @Get('modifier-groups')
  @HttpCacheTTL(60)
  async getModifierGroups(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    const modifierGroups = await this.menuService.getModifierGroups(businessId);
    return { modifierGroups };
  }

  @Get('modifier-groups/:groupId')
  async getModifierGroupById(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
  ) {
    const modifierGroup = await this.menuService.getModifierGroupById(
      businessId,
      groupId,
    );
    return { modifierGroup };
  }

  @Post('modifier-groups')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async createModifierGroup(
    @Param('businessId') businessId: string,
    @Body() dto: CreateModifierGroupDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const modifierGroup = await this.menuService.createModifierGroup(
      businessId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Modifier group created successfully',
      modifierGroup,
    };
  }

  @Patch('modifier-groups/:groupId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateModifierGroup(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Body() dto: UpdateModifierGroupDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const modifierGroup = await this.menuService.updateModifierGroup(
      businessId,
      groupId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Modifier group updated successfully',
      modifierGroup,
    };
  }

  @Delete('modifier-groups/:groupId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async deleteModifierGroup(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    await this.menuService.deleteModifierGroup(
      businessId,
      groupId,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Modifier group deleted successfully',
    };
  }

  // ==================== GROUPS ====================

  @Get('groups')
  async getGroups(@Param('businessId') businessId: string) {
    return this.menuService.getGroups(businessId);
  }

  @Post('groups')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
  async getPOSLayout(@Param('businessId') businessId: string) {
    return this.menuService.getPOSLayout(businessId);
  }

  @Put('pos-layout')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
  async getFavorites(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ) {
    return this.menuService.getFavorites(businessId, session.user.id);
  }

  @Post('favorites')
  async addFavorite(
    @Param('businessId') businessId: string,
    @Body('menuItemId') menuItemId: string,
    @Session() session: UserSession,
  ) {
    const favorite = await this.menuService.addFavorite(
      businessId,
      session.user.id,
      menuItemId,
    );
    return { message: 'Added to favorites', favorite };
  }

  @Delete('favorites/:menuItemId')
  @HttpCode(HttpStatus.OK)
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
  async lookupByBarcode(
    @Param('businessId') businessId: string,
    @Query('barcode') barcode: string,
    @Session() session: UserSession,
  ) {
    if (!barcode) {
      throw new NotFoundException('Barcode query parameter is required');
    }

    const item = await this.menuService.getItemByBarcode(businessId, barcode);
    return { item };
  }

  // ==================== ITEMS ====================

  @Get('items')
  async getItems(
    @Param('businessId') businessId: string,
    @Query('categoryId') categoryId: string | undefined,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Session() session?: UserSession,
  ) {
    const result = await this.menuService.getItems(businessId, categoryId, {
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
    return result;
  }

  @Get('items/:itemId')
  async getItemById(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Session() session: UserSession,
  ) {
    const item = await this.menuService.getItemById(businessId, itemId);
    return { item };
  }

  @Post('items')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async createItem(
    @Param('businessId') businessId: string,
    @Body() dto: CreateMenuItemDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const item = await this.menuService.createItem(
      businessId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Menu item created successfully',
      item,
    };
  }

  @Patch('items/:itemId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async updateItem(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateMenuItemDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const item = await this.menuService.updateItem(
      businessId,
      itemId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );
    return {
      message: 'Menu item updated successfully',
      item,
    };
  }

  @Delete('items/:itemId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async deleteItem(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    await this.menuService.deleteItem(businessId, itemId, session.user.id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return {
      message: 'Menu item deleted successfully',
    };
  }

  @Post('items/:itemId/toggle-availability')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
      item,
    };
  }

  @Post('items/bulk-availability')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async bulkUpdateAvailability(
    @Param('businessId') businessId: string,
    @Body() body: { itemIds: string[]; isAvailable: boolean },
    @Session() session: UserSession,
  ) {
    const items = await this.menuService.bulkUpdateAvailability(
      businessId,
      body.itemIds,
      body.isAvailable,
      session.user.id,
    );
    return {
      message: `${items.length} items updated`,
      items,
    };
  }

  @Patch('items/bulk-price')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
    };
  }

  @Post('seed-categories')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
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
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async seedTemplate(
    @Param('businessId') businessId: string,
    @Body() body: { template: string },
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

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async bulkImport(
    @Param('businessId') businessId: string,
    @Body()
    body: {
      items: {
        name: string;
        price: number;
        category: string;
        description?: string;
      }[];
    },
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
