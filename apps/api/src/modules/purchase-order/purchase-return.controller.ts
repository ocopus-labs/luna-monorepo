import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { PurchaseReturnService } from './purchase-return.service';
import type { PurchaseActor } from './purchase-order.service';
import {
  CreatePurchaseReturnDto,
  PurchaseReturnListQueryDto,
  PurchaseReturnListResponseDto,
  PurchaseReturnPreviewDto,
  PurchaseReturnResponseDto,
  PurchaseReturnReturnableQueryDto,
  PurchaseReturnReturnableResponseDto,
} from './dto';

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface ReturnRequest {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ReturnRequest): PurchaseActor => ({
  userId: session.user.id,
  name: session.user.name || 'Unknown',
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Purchase returns / debit notes (RX-06, retail-ERP plan §6 lane A). Gated on
 * `purchasing` (covered by `inventory`, as bills). Cost documents: reads and
 * the PDF for MANAGER+ and ACCOUNTANT; previewing and entering a return for
 * MANAGER+. STAFF never see them. Uncached. Online only (a back-office
 * document; the offline transport refuses writes). A debit note stands once
 * issued: there is no edit or cancel.
 */
@Controller('business/:businessId/purchase-returns')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('purchasing')
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class PurchaseReturnController {
  constructor(private readonly returns: PurchaseReturnService) {}

  @Get()
  @ApiOkResponse({ type: PurchaseReturnListResponseDto })
  async list(
    @Param('businessId') businessId: string,
    @Query() query: PurchaseReturnListQueryDto,
  ): Promise<PurchaseReturnListResponseDto> {
    const { limit, offset } = clampPagination(query.limit, query.offset);
    return this.returns.list(businessId, {
      kind: query.kind,
      supplierId: query.supplierId,
      billId: query.billId,
      q: query.q,
      limit,
      offset,
    });
  }

  @Get('returnable')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseReturnReturnableResponseDto })
  async returnable(
    @Param('businessId') businessId: string,
    @Query() query: PurchaseReturnReturnableQueryDto,
  ): Promise<PurchaseReturnReturnableResponseDto> {
    return this.returns.returnable(businessId, {
      billId: query.billId,
      receiptId: query.receiptId,
    });
  }

  @Get(':id')
  @ApiOkResponse({ type: PurchaseReturnResponseDto })
  async findOne(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ): Promise<PurchaseReturnResponseDto> {
    return { purchaseReturn: await this.returns.findById(businessId, id) };
  }

  /** The debit note as a PDF (cost roles; never bank details). */
  @Get(':id/pdf')
  @AllowClosingBusiness()
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async pdf(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.returns.pdfFor(businessId, id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'private, no-store',
    });
    return res.send(buffer);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: PurchaseReturnPreviewDto })
  async preview(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePurchaseReturnDto,
    @Session() session: UserSession,
    @Req() req: ReturnRequest,
  ): Promise<PurchaseReturnPreviewDto> {
    return this.returns.preview(businessId, dto, actorOf(session, req));
  }

  @Post()
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: PurchaseReturnResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreatePurchaseReturnDto,
    @Session() session: UserSession,
    @Req() req: ReturnRequest,
  ): Promise<PurchaseReturnResponseDto> {
    return this.returns.create(businessId, dto, actorOf(session, req));
  }
}
