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
  HttpCacheTTL,
  RequireBusinessFeature,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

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

  @Get()
  @HttpCacheTTL(30)
  async findAll(
    @Param('businessId') businessId: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const pagination = clampPagination(limit, offset);
    return this.purchaseOrderService.findAll(businessId, {
      status,
      limit: pagination.limit,
      offset: pagination.offset,
    });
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
  ) {
    const purchaseOrder = await this.purchaseOrderService.findById(
      businessId,
      id,
    );
    return { purchaseOrder };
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
