import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { Sanitize, UserSession } from 'src/lib/common';
import {
  BulkUpdatePricesDto,
  CatalogMessageResponseDto,
  CategoriesMutationResponseDto,
  CategoryMutationResponseDto,
  CreateCategoryDto,
  CreateGroupDto,
  CreateMenuItemDto,
  CreateModifierGroupDto,
  GenerateVariantsDto,
  GenerateVariantsResponseDto,
  MenuItemBulkResponseDto,
  MenuItemMutationResponseDto,
  ModifierGroupMutationResponseDto,
  QuickGroupMutationResponseDto,
  ReorderCategoriesDto,
  SetItemVariantsDto,
  UpdateCategoryDto,
  UpdateGroupDto,
  UpdateMenuItemDto,
  UpdateModifierGroupDto,
  UpdateVariantDto,
} from 'src/modules/menu';
import { BrandCatalogService } from './brand-catalog.service';
import { BrandPublishService } from './brand-publish.service';
import {
  AdoptIntoBrandDto,
  AdoptPreviewResponseDto,
  AdoptResponseDto,
  BrandCatalogCreatedResponseDto,
  BrandCatalogResponseDto,
  BrandPolicyResponseDto,
  BrandPublishResponseDto,
  CreateBrandCatalogDto,
  PublishBrandCatalogDto,
  UpdateBrandPolicyDto,
} from './dto';

/**
 * CAT-8a: the brand catalog, written by franchise HQ (foundations plan §3.2,
 * §3.4, §3.5). Franchise routes carry no `:businessId`, so the business
 * guards don't apply; every handler goes through `BrandCatalogService`,
 * which checks `validateFranchiseAccess` first (writes: `franchise_owner`;
 * reads: any HQ member). Outlet staff have no franchise membership, so they
 * get 403 `FRANCHISE_ACCESS_DENIED`.
 *
 * Each write is one transaction that writes the brand rows and bumps every
 * member outlet's catalog revision (change feed + price book per outlet);
 * outlets hear `catalog:changed` after commit. Options are edited through
 * their modifier group (`options`) or their item (`modifiers`), as at an
 * outlet. Bodies are the outlet catalog DTOs; outlet-only fields (team
 * members, resources, recipes) are refused on brand items.
 *
 * Literal routes (`items/bulk-price`, `categories/reorder`) come before the
 * `:id` routes.
 */
@Controller('franchise/:franchiseId/catalog')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class BrandCatalogController {
  constructor(
    private readonly brand: BrandCatalogService,
    private readonly publisher: BrandPublishService,
  ) {}

  private static ctx(req: Request) {
    return { ipAddress: req.ip, userAgent: req.headers['user-agent'] };
  }

  @Get()
  @ApiOkResponse({ type: BrandCatalogResponseDto })
  async get(
    @Param('franchiseId') franchiseId: string,
    @Session() session: UserSession,
  ) {
    return this.brand.get(franchiseId, session.user.id);
  }

  @Post()
  @ApiCreatedResponse({ type: BrandCatalogCreatedResponseDto })
  async create(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateBrandCatalogDto,
    @Session() session: UserSession,
  ) {
    const catalog = await this.brand.create(
      franchiseId,
      dto.currency,
      session.user.id,
    );
    return { message: 'Brand menu created', catalog };
  }

  @Patch('policy')
  @ApiOkResponse({ type: BrandPolicyResponseDto })
  async setPolicy(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: UpdateBrandPolicyDto,
    @Session() session: UserSession,
  ) {
    return this.brand.setPolicy(franchiseId, dto, session.user.id);
  }

  // ── RX-40: publish to outlets ──

  /**
   * Which outlets in the caller's HQ scope a publish reaches, and why each
   * other one is skipped (not on Enterprise, another currency, not active).
   * Any HQ member.
   */
  @Get('publish')
  @ApiOkResponse({ type: BrandPublishResponseDto })
  async publishPreview(
    @Param('franchiseId') franchiseId: string,
    @Session() session: UserSession,
  ) {
    return this.publisher.preview(franchiseId, session.user.id);
  }

  /**
   * Publish to outlets (all in scope, or `businessIds`; the web sends one at
   * a time for its progress list): each outlet's revision moves and, at a
   * retail outlet with Inventory, brand sizes get their stock item. One
   * transaction per outlet, audited; idempotent. Franchise owner, RX-36
   * write gate.
   */
  @Post('publish')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BrandPublishResponseDto })
  async publish(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: PublishBrandCatalogDto,
    @Session() session: UserSession,
  ) {
    return this.publisher.publish(
      franchiseId,
      session.user.id,
      dto.businessIds,
    );
  }

  // ── CAT-8b: adopt an outlet's own item into a brand item ──

  /**
   * Dry run: what adopting would change at the outlet, and what refuses it
   * (`ok` false + `plan.blockers`). Writes nothing.
   */
  @Post('adopt/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdoptPreviewResponseDto })
  async previewAdopt(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: AdoptIntoBrandDto,
    @Session() session: UserSession,
  ) {
    return this.brand.previewAdopt(franchiseId, dto, session.user.id);
  }

  /**
   * Adopt (HQ-confirmed): archive the outlet's item, move its recipes, stock
   * states and favorites to the brand item and write the alias reports group
   * through, in one transaction. 409 `CATALOG_ADOPT_REFUSED` with
   * `details.blockers` when the preview would not be ok.
   */
  @Post('adopt')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AdoptResponseDto })
  async adopt(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: AdoptIntoBrandDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const out = await this.brand.adopt(
      franchiseId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Item adopted into the brand menu', ...out };
  }

  // ── Categories ──

  @Post('categories/reorder')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: CategoriesMutationResponseDto })
  async reorderCategories(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: ReorderCategoriesDto,
    @Session() session: UserSession,
  ) {
    const categories = await this.brand.reorderCategories(
      franchiseId,
      dto.categoryIds,
      session.user.id,
    );
    return { message: 'Categories reordered successfully', categories };
  }

  @Post('categories')
  @ApiCreatedResponse({ type: CategoryMutationResponseDto })
  async createCategory(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateCategoryDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const category = await this.brand.createCategory(
      franchiseId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Category created successfully', category };
  }

  @Patch('categories/:categoryId')
  @ApiOkResponse({ type: CategoryMutationResponseDto })
  async updateCategory(
    @Param('franchiseId') franchiseId: string,
    @Param('categoryId') categoryId: string,
    @Body() dto: UpdateCategoryDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const category = await this.brand.updateCategory(
      franchiseId,
      categoryId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Category updated successfully', category };
  }

  @Delete('categories/:categoryId')
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteCategory(
    @Param('franchiseId') franchiseId: string,
    @Param('categoryId') categoryId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.brand.deleteCategory(
      franchiseId,
      categoryId,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Category deleted successfully' };
  }

  // ── Items ──

  @Patch('items/bulk-price')
  @ApiOkResponse({ type: MenuItemBulkResponseDto })
  async bulkUpdatePrices(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: BulkUpdatePricesDto,
    @Session() session: UserSession,
  ) {
    const { updatedCount, items } = await this.brand.bulkUpdatePrices(
      franchiseId,
      dto.updates,
      session.user.id,
    );
    return {
      message: `${updatedCount} item${updatedCount !== 1 ? 's' : ''} updated`,
      updatedCount,
      items,
    };
  }

  @Post('items')
  @ApiCreatedResponse({ type: MenuItemMutationResponseDto })
  async createItem(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateMenuItemDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.brand.createItem(
      franchiseId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Menu item created successfully', item };
  }

  @Patch('items/:itemId')
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async updateItem(
    @Param('franchiseId') franchiseId: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateMenuItemDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.brand.updateItem(
      franchiseId,
      itemId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Menu item updated successfully', item };
  }

  /** Archives the brand item for every outlet (never a hard delete). */
  @Delete('items/:itemId')
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteItem(
    @Param('franchiseId') franchiseId: string,
    @Param('itemId') itemId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.brand.deleteItem(
      franchiseId,
      itemId,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Menu item deleted successfully' };
  }

  // ── RX-39: brand variants ──

  /**
   * A brand item's whole variant set (as `PUT …/menu/items/:itemId/variants`
   * at an outlet). 409 `CATALOG_VERSION_CONFLICT` on a stale
   * `expectedVersion`; 409 when a code is taken in the brand catalog or by a
   * member outlet's own item or variant.
   */
  @Put('items/:itemId/variants')
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async setItemVariants(
    @Param('franchiseId') franchiseId: string,
    @Param('itemId') itemId: string,
    @Body() dto: SetItemVariantsDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.brand.setItemVariants(
      franchiseId,
      itemId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Variants saved', item };
  }

  /**
   * RX-13's generator on a brand item: every missing combination, SKUs from
   * a pattern, internal EAN-13s. `stockLink` is refused (400): each outlet
   * gets a variant's stock item on its first stock touch.
   */
  @Post('items/:itemId/variants/generate')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: GenerateVariantsResponseDto })
  async generateVariants(
    @Param('franchiseId') franchiseId: string,
    @Param('itemId') itemId: string,
    @Body() dto: GenerateVariantsDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const out = await this.brand.generateVariants(
      franchiseId,
      itemId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return {
      message: 'Variants generated',
      item: out.item,
      addedIds: out.addedIds,
      stockLinked: out.stockLinked,
    };
  }

  @Patch('items/:itemId/variants/:variantId')
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async updateVariant(
    @Param('franchiseId') franchiseId: string,
    @Param('itemId') itemId: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.brand.updateVariant(
      franchiseId,
      itemId,
      variantId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Variant updated', item };
  }

  /** Leaves every outlet's menu; order history and stock keep its id. */
  @Delete('items/:itemId/variants/:variantId')
  @ApiOkResponse({ type: MenuItemMutationResponseDto })
  async deleteVariant(
    @Param('franchiseId') franchiseId: string,
    @Param('itemId') itemId: string,
    @Param('variantId') variantId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const item = await this.brand.deleteVariant(
      franchiseId,
      itemId,
      variantId,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Variant removed', item };
  }

  // ── Modifier groups (and their options) ──

  @Post('modifier-groups')
  @ApiCreatedResponse({ type: ModifierGroupMutationResponseDto })
  async createModifierGroup(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateModifierGroupDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const modifierGroup = await this.brand.createModifierGroup(
      franchiseId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Modifier group created successfully', modifierGroup };
  }

  @Patch('modifier-groups/:groupId')
  @ApiOkResponse({ type: ModifierGroupMutationResponseDto })
  async updateModifierGroup(
    @Param('franchiseId') franchiseId: string,
    @Param('groupId') groupId: string,
    @Body() dto: UpdateModifierGroupDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    const modifierGroup = await this.brand.updateModifierGroup(
      franchiseId,
      groupId,
      dto,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Modifier group updated successfully', modifierGroup };
  }

  @Delete('modifier-groups/:groupId')
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteModifierGroup(
    @Param('franchiseId') franchiseId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    await this.brand.deleteModifierGroup(
      franchiseId,
      groupId,
      session.user.id,
      BrandCatalogController.ctx(req),
    );
    return { message: 'Modifier group deleted successfully' };
  }

  // ── Quick groups ──

  @Post('groups')
  @ApiCreatedResponse({ type: QuickGroupMutationResponseDto })
  async createGroup(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: CreateGroupDto,
    @Session() session: UserSession,
  ) {
    const group = await this.brand.createGroup(
      franchiseId,
      dto,
      session.user.id,
    );
    return { message: 'Group created successfully', group };
  }

  @Patch('groups/:groupId')
  @ApiOkResponse({ type: QuickGroupMutationResponseDto })
  async updateGroup(
    @Param('franchiseId') franchiseId: string,
    @Param('groupId') groupId: string,
    @Body() dto: UpdateGroupDto,
    @Session() session: UserSession,
  ) {
    const group = await this.brand.updateGroup(
      franchiseId,
      groupId,
      dto,
      session.user.id,
    );
    return { message: 'Group updated successfully', group };
  }

  @Delete('groups/:groupId')
  @ApiOkResponse({ type: CatalogMessageResponseDto })
  async deleteGroup(
    @Param('franchiseId') franchiseId: string,
    @Param('groupId') groupId: string,
    @Session() session: UserSession,
  ) {
    await this.brand.deleteGroup(franchiseId, groupId, session.user.id);
    return { message: 'Group deleted successfully' };
  }
}
