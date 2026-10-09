import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  Query,
  Req,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Session } from '@thallesp/nestjs-better-auth';
import { PurchaseOrderService } from './purchase-order.service';
import {
  CreatePurchaseOrderDto,
  ReceiveItemsDto,
  CreateAutoReorderRuleDto,
} from './dto';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { canSeeStockCost } from '@ocopus/domain';

/**
 * PO prices are costs (D19): STAFF read quantities and status only.
 */
function withoutCosts<
  T extends { totalAmount: unknown; items: Array<{ unitPrice: unknown }> },
>(po: T, canSeeCost: boolean): T {
  if (canSeeCost) return po;
  return {
    ...po,
    totalAmount: null,
    items: po.items.map((i) => ({ ...i, unitPrice: null })),
  };
}

@Controller('business/:businessId/purchase-orders')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class PurchaseOrderController {
  private readonly logger = new Logger(PurchaseOrderController.name);

  constructor(private purchaseOrderService: PurchaseOrderService) {}

  @Post()
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePurchaseOrderDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const po = await this.purchaseOrderService.create(
      businessId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );

    return {
      message: 'Purchase order created successfully',
      purchaseOrder: po,
    };
  }

  /** Uncached (BE-INV-11): a receive must show on the next read. */
  @Get()
  async findAll(
    @Param('businessId') businessId: string,
    @Req() req: { businessUser?: { role?: string | null } },
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    const result = await this.purchaseOrderService.findAll(businessId, {
      status,
      limit: pagination.limit,
      offset: pagination.offset,
    });
    const see = canSeeStockCost(req?.businessUser?.role);
    return {
      ...result,
      orders: result.orders.map((o) => withoutCosts(o, see)),
    };
  }

  @Get('auto-reorder/rules')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async getAutoReorderRules(@Param('businessId') businessId: string) {
    const rules =
      await this.purchaseOrderService.findAutoReorderRules(businessId);
    return { rules };
  }

  @Post('auto-reorder/rules')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async createAutoReorderRule(
    @Param('businessId') businessId: string,
    @Body() dto: CreateAutoReorderRuleDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const rule = await this.purchaseOrderService.upsertAutoReorderRule(
      businessId,
      dto,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );

    return {
      message: 'Auto-reorder rule saved successfully',
      rule,
    };
  }

  @Get(':id')
  async findById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: { businessUser?: { role?: string | null } },
  ) {
    const purchaseOrder = await this.purchaseOrderService.findById(
      businessId,
      id,
    );
    return {
      purchaseOrder: withoutCosts(
        purchaseOrder,
        canSeeStockCost(req?.businessUser?.role),
      ),
    };
  }

  @Patch(':id/send')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async markSent(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const purchaseOrder = await this.purchaseOrderService.markSent(
      businessId,
      id,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );

    return {
      message: 'Purchase order marked as sent',
      purchaseOrder,
    };
  }

  @Post(':id/receive')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async receiveItems(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ReceiveItemsDto,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const purchaseOrder = await this.purchaseOrderService.receiveItems(
      businessId,
      id,
      dto,
      session.user.id,
      session.user.name || 'Unknown',
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );

    return {
      message: 'Items received successfully',
      purchaseOrder,
    };
  }

  @Patch(':id/cancel')
  @BusinessRoles(
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.MANAGER,
  )
  async cancel(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: any,
  ) {
    const purchaseOrder = await this.purchaseOrderService.cancel(
      businessId,
      id,
      session.user.id,
      {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      },
    );

    return {
      message: 'Purchase order cancelled',
      purchaseOrder,
    };
  }
}
