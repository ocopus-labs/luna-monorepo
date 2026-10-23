import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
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
import {
  PurchaseOrderService,
  type PurchaseActor,
} from './purchase-order.service';
import {
  AutoReorderRuleListResponseDto,
  AutoReorderRuleResponseDto,
  CreateAutoReorderRuleDto,
  CreatePurchaseOrderDto,
  PurchaseOrderListQueryDto,
  PurchaseOrderListResponseDto,
  PurchaseOrderResponseDto,
  ReceiveItemsDto,
  ReceivePurchaseOrderResponseDto,
  SendPurchaseOrderDto,
  UpdatePurchaseOrderDto,
} from './dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface PoRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: PoRequest): PurchaseActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

const seesCost = (req: PoRequest) => canSeeStockCost(req?.businessUser?.role);

/**
 * Purchase orders (PRD 09 §5.3, inventory-brief §3, §5.7). Reads for any
 * member (STAFF without prices, D19); create, edit, send, cancel and rules
 * MGR+; receive MGR+ and STAFF (D14: STAFF only against a sent PO, which is
 * the only kind that can be received). Uncached (BE-INV-11).
 */
@Controller('business/:businessId/purchase-orders')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('inventory')
export class PurchaseOrderController {
  constructor(private purchaseOrderService: PurchaseOrderService) {}

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: PurchaseOrderResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePurchaseOrderDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<PurchaseOrderResponseDto> {
    const result = await this.purchaseOrderService.create(
      businessId,
      dto,
      actorOf(session, req),
    );
    return {
      message:
        result.purchaseOrder.status === 'sent'
          ? 'Purchase order saved and sent'
          : 'Purchase order saved as a draft',
      ...result,
    };
  }

  @Get()
  @ApiOkResponse({ type: PurchaseOrderListResponseDto })
  async findAll(
    @Param('businessId') businessId: string,
    @Req() req: PoRequest,
    @Query() query: PurchaseOrderListQueryDto,
  ): Promise<PurchaseOrderListResponseDto> {
    const pagination = clampPagination(query.limit, query.offset);
    return this.purchaseOrderService.findAll(
      businessId,
      {
        status: query.status,
        supplierId: query.supplierId,
        source: query.source,
        q: query.q,
        inventoryItemId: query.inventoryItemId,
        limit: pagination.limit,
        offset: pagination.offset,
      },
      seesCost(req),
    );
  }

  @Get('auto-reorder/rules')
  // Pricing v3 §3.11: PRO (plan-only, depends on `inventory`).
  @RequireBusinessFeature('inventory-automation')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: AutoReorderRuleListResponseDto })
  async getAutoReorderRules(
    @Param('businessId') businessId: string,
  ): Promise<AutoReorderRuleListResponseDto> {
    return {
      rules: await this.purchaseOrderService.findAutoReorderRules(businessId),
    };
  }

  @Post('auto-reorder/rules')
  @RequireBusinessFeature('inventory-automation')
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: AutoReorderRuleResponseDto })
  async createAutoReorderRule(
    @Param('businessId') businessId: string,
    @Body() dto: CreateAutoReorderRuleDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<AutoReorderRuleResponseDto> {
    const rule = await this.purchaseOrderService.upsertAutoReorderRule(
      businessId,
      dto,
      actorOf(session, req),
    );
    return { message: 'Auto-reorder rule saved', rule };
  }

  @Get(':id')
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  async findById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: PoRequest,
  ): Promise<PurchaseOrderResponseDto> {
    return {
      purchaseOrder: await this.purchaseOrderService.findById(
        businessId,
        id,
        seesCost(req),
      ),
    };
  }

  @Patch(':id')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdatePurchaseOrderDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<PurchaseOrderResponseDto> {
    return {
      message: 'Draft saved',
      purchaseOrder: await this.purchaseOrderService.update(
        businessId,
        id,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Patch(':id/send')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  async markSent(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: SendPurchaseOrderDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<PurchaseOrderResponseDto> {
    return {
      message: 'Purchase order marked as sent',
      purchaseOrder: await this.purchaseOrderService.markSent(
        businessId,
        id,
        actorOf(session, req),
        dto?.supplierId,
      ),
    };
  }

  @Post(':id/receive')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  @ApiCreatedResponse({ type: ReceivePurchaseOrderResponseDto })
  async receiveItems(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ReceiveItemsDto,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<ReceivePurchaseOrderResponseDto> {
    const result = await this.purchaseOrderService.receiveItems(
      businessId,
      id,
      dto,
      actorOf(session, req),
    );
    return {
      message: result.idempotentReplay
        ? 'Already received'
        : 'Delivery received',
      ...result,
    };
  }

  @Patch(':id/cancel')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseOrderResponseDto })
  async cancel(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: PoRequest,
  ): Promise<PurchaseOrderResponseDto> {
    return {
      message: 'Purchase order cancelled',
      purchaseOrder: await this.purchaseOrderService.cancel(
        businessId,
        id,
        actorOf(session, req),
      ),
    };
  }
}
