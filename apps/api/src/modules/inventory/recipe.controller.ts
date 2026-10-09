import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { canSeeStockCost } from '@ocopus/domain';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { RecipeService, type Actor } from './recipe.service';
import type { InventoryRequest } from './inventory-request';
import {
  CatalogRecipeSummaryResponseDto,
  GroupRecipesResponseDto,
  ItemCostingResponseDto,
  ItemRecipeResponseDto,
  SaveGroupOptionRecipeDto,
  SaveItemRecipeDto,
} from './dto';

const EDITORS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

const actorOf = (session: UserSession, req: InventoryRequest): Actor => ({
  userId: session.user.id,
  canSeeCost: canSeeStockCost(req?.businessUser?.role),
  context: { ipAddress: req?.ip, userAgent: req?.headers?.['user-agent'] },
});

/**
 * Recipes live on the catalog (inventory-brief D6): these routes sit under
 * `…/menu/…` but belong to inventory, and need the `inventory` feature. With
 * it off the catalog shows no Recipe section, food cost or stock state
 * (BE-INV-32), so nothing here is reachable.
 */
@Controller('business/:businessId/menu')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class RecipeController {
  constructor(private readonly recipes: RecipeService) {}

  /** Recipe coverage, review flags, stock state and (cost roles) food cost per item. */
  @Get('recipes/summary')
  @ApiOkResponse({ type: CatalogRecipeSummaryResponseDto })
  async summary(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
  ) {
    return this.recipes.catalogSummary(businessId, {
      canSeeCost: canSeeStockCost(req?.businessUser?.role),
    });
  }

  @Get('items/:itemId/recipe')
  @ApiOkResponse({ type: ItemRecipeResponseDto })
  async getItemRecipe(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Req() req: InventoryRequest,
  ) {
    return this.recipes.getItemRecipe(businessId, itemId, {
      canSeeCost: canSeeStockCost(req?.businessUser?.role),
    });
  }

  @Put('items/:itemId/recipe')
  @ApiOkResponse({ type: ItemRecipeResponseDto })
  @BusinessRoles(...EDITORS)
  async saveItemRecipe(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() dto: SaveItemRecipeDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.recipes.saveItemRecipe(
      businessId,
      itemId,
      dto,
      actorOf(session, req),
    );
  }

  /** Live food cost and margin from the current average costs (BE-INV-09). */
  @Get('items/:itemId/costing')
  @ApiOkResponse({ type: ItemCostingResponseDto })
  @BusinessRoles(...EDITORS, USER_ROLES.ACCOUNTANT)
  async getCosting(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
  ) {
    return this.recipes.getCosting(businessId, itemId);
  }

  @Get('modifier-groups/:groupId/recipes')
  @ApiOkResponse({ type: GroupRecipesResponseDto })
  async getGroupRecipes(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Req() req: InventoryRequest,
  ) {
    return this.recipes.getGroupRecipes(businessId, groupId, {
      canSeeCost: canSeeStockCost(req?.businessUser?.role),
    });
  }

  @Put('modifier-groups/:groupId/options/:optionId/recipe')
  @ApiOkResponse({ type: GroupRecipesResponseDto })
  @BusinessRoles(...EDITORS)
  async saveGroupOptionRecipe(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Param('optionId') optionId: string,
    @Body() dto: SaveGroupOptionRecipeDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.recipes.saveGroupOptionRecipe(
      businessId,
      groupId,
      optionId,
      { optionId, mode: dto.mode, lines: dto.lines },
      actorOf(session, req),
    );
  }

  @Delete('modifier-groups/:groupId/options/:optionId/recipe')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: GroupRecipesResponseDto })
  @BusinessRoles(...EDITORS)
  async deleteGroupOptionRecipe(
    @Param('businessId') businessId: string,
    @Param('groupId') groupId: string,
    @Param('optionId') optionId: string,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ) {
    return this.recipes.saveGroupOptionRecipe(
      businessId,
      groupId,
      optionId,
      null,
      actorOf(session, req),
    );
  }
}
