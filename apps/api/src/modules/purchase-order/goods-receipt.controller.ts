import {
  Body,
  Controller,
  Get,
  Param,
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
import { GoodsReceiptService } from './goods-receipt.service';
import type { PurchaseActor } from './purchase-order.service';
import {
  CreateGoodsReceiptDto,
  GoodsReceiptListQueryDto,
  GoodsReceiptListResponseDto,
  GoodsReceiptLookupQueryDto,
  GoodsReceiptLookupResponseDto,
  GoodsReceiptResponseDto,
} from './dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface GrnRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: GrnRequest): PurchaseActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

const seesCost = (req: GrnRequest) => canSeeStockCost(req?.businessUser?.role);

/**
 * Goods receipts (RX-04, retail-ERP plan §6 lane A). Gated on `purchasing`,
 * which `inventory` covers (RX-01 alias), so every inventory business keeps
 * it without a second toggle. Reads for any member (costs for cost roles,
 * D19); the scan lookup for MGR+ and STAFF (who receive POs, D14); a direct
 * receipt without a PO needs a cost, so MGR+. Receiving against a PO stays
 * `POST …/purchase-orders/:id/receive`. Uncached.
 */
@Controller('business/:businessId/goods-receipts')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('purchasing')
export class GoodsReceiptController {
  constructor(private readonly receipts: GoodsReceiptService) {}

  @Get()
  @ApiOkResponse({ type: GoodsReceiptListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: GoodsReceiptListQueryDto,
    @Req() req: GrnRequest,
  ): Promise<GoodsReceiptListResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.receipts.list(
      businessId,
      {
        supplierId: query.supplierId,
        purchaseOrderId: query.purchaseOrderId,
        kind: query.kind,
        q: query.q,
        limit,
        offset,
      },
      seesCost(req),
    );
  }

  @Get('lookup')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  @ApiOkResponse({ type: GoodsReceiptLookupResponseDto })
  async lookup(
    @Param('businessId') businessId: string,
    @Query() query: GoodsReceiptLookupQueryDto,
    @Req() req: GrnRequest,
  ): Promise<GoodsReceiptLookupResponseDto> {
    return this.receipts.lookup(
      businessId,
      query.code,
      query.purchaseOrderId,
      seesCost(req),
    );
  }

  @Get(':id')
  @ApiOkResponse({ type: GoodsReceiptResponseDto })
  async findOne(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: GrnRequest,
  ): Promise<GoodsReceiptResponseDto> {
    return {
      receipt: await this.receipts.findById(businessId, id, seesCost(req)),
    };
  }

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: GoodsReceiptResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateGoodsReceiptDto,
    @Session() session: UserSession,
    @Req() req: GrnRequest,
  ): Promise<GoodsReceiptResponseDto> {
    return this.receipts.createDirect(businessId, dto, actorOf(session, req));
  }
}
