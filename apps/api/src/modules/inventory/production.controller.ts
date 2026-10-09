import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { canSeeStockCost } from '@ocopus/domain';
import {
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { InventoryRequest } from './inventory-request';
import type { InventoryActor } from './inventory.service';
import { ProductionService } from './production.service';
import {
  PrepItemListResponseDto,
  PrepRecipeResponseDto,
  ProduceBatchDto,
  ProduceBatchResponseDto,
  ProductionBatchListResponseDto,
  ProductionBatchQueryDto,
  SavePrepRecipeDto,
} from './dto/production.dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

const actorOf = (
  session: UserSession,
  req: InventoryRequest,
): InventoryActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role,
  context: { ipAddress: req?.ip, userAgent: req?.headers?.['user-agent'] },
});

/**
 * Prep items, their batch recipes and production (inventory-brief §3, §5.8):
 * reads for any member (costs MGR+/ACCT only, D19), recipe writes MGR+,
 * producing a batch STAFF and above.
 */
@Controller('business/:businessId/inventory')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @Get('prep/items')
  @ApiOkResponse({ type: PrepItemListResponseDto })
  async prepItems(
    @Param('businessId') businessId: string,
    @Req() req: InventoryRequest,
  ): Promise<PrepItemListResponseDto> {
    return {
      items: await this.production.listPrepItems(
        businessId,
        canSeeStockCost(req?.businessUser?.role),
      ),
    };
  }

  @Get('prep/batches')
  @ApiOkResponse({ type: ProductionBatchListResponseDto })
  async batches(
    @Param('businessId') businessId: string,
    @Query() query: ProductionBatchQueryDto,
    @Req() req: InventoryRequest,
  ): Promise<ProductionBatchListResponseDto> {
    const page = clampPagination(query.limit, query.offset);
    return this.production.listBatches(
      businessId,
      { prepItemId: query.prepItemId, ...page },
      canSeeStockCost(req?.businessUser?.role),
    );
  }

  @Get(':id/recipe')
  @ApiOkResponse({ type: PrepRecipeResponseDto })
  async getRecipe(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: InventoryRequest,
  ): Promise<PrepRecipeResponseDto> {
    return {
      recipe: await this.production.getRecipe(
        businessId,
        id,
        canSeeStockCost(req?.businessUser?.role),
      ),
    };
  }

  @Put(':id/recipe')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PrepRecipeResponseDto })
  async saveRecipe(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: SavePrepRecipeDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<PrepRecipeResponseDto> {
    return {
      recipe: await this.production.saveRecipe(
        businessId,
        id,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Post(':id/produce')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  @ApiCreatedResponse({ type: ProduceBatchResponseDto })
  async produce(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ProduceBatchDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<ProduceBatchResponseDto> {
    const result = await this.production.produce(
      businessId,
      id,
      dto,
      actorOf(session, req),
    );
    return {
      message: result.idempotentReplay ? 'Already produced' : 'Batch produced',
      ...result,
    };
  }
}
