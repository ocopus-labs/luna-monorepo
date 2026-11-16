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
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  clampPagination,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import type { InventoryActor } from '../inventory.service';
import type { InventoryRequest } from '../inventory-request';
import {
  CancelTransferDto,
  CreateTransferDto,
  DispatchTransferDto,
  ReceiveTransferDto,
  StockElsewhereQueryDto,
  StockElsewhereResponseDto,
  StockTransferListResponseDto,
  StockTransferResponseDto,
  TransferActionDto,
  TransferInwardRegisterResponseDto,
  TransferListQueryDto,
  TransferPartnersResponseDto,
  TransferRegisterQueryDto,
} from '../dto/transfer.dto';
import { TransferService } from './transfer.service';

/** MANAGER and above work transfers (`canManageTransfers`); STAFF is refused. */
export const TRANSFER_MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.MANAGER,
] as const;

/** Reads: the managers and the accountant (`canViewTransfers`). */
export const TRANSFER_READERS = [
  ...TRANSFER_MANAGERS,
  USER_ROLES.ACCOUNTANT,
] as const;

/** "Other branches" quantities: the readers and STAFF (no cost or value in it). */
export const STOCK_ELSEWHERE_READERS = [
  ...TRANSFER_READERS,
  USER_ROLES.STAFF,
] as const;

interface PdfResponse {
  set(headers: Record<string, string>): void;
  send(body: Buffer): unknown;
}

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
 * Stock transfers (RX-09): request → approve → dispatch (challan) → receive,
 * between outlets of one entity on one GSTIN. `stock-transfers` is a
 * GROWTH feature since pricing v4 (FeatureAccessGuard); the service also
 * requires HQ coverage on both outlets (RX-36: Growth+ for a same-owner
 * company outlet, Enterprise for a franchisee) and enforces the sides: only
 * the source approves and dispatches, only the destination receives. Online
 * only (a back-office document; retail-erp-plan §5 "Offline").
 */
@Controller('business/:businessId/inventory/transfers')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('stock-transfers')
export class TransferController {
  constructor(private readonly transfers: TransferService) {}

  @Get()
  @ApiOkResponse({ type: StockTransferListResponseDto })
  @BusinessRoles(...TRANSFER_READERS)
  list(
    @Param('businessId') businessId: string,
    @Query() query: TransferListQueryDto,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferListResponseDto> {
    const p = clampPagination(query.limit, query.offset);
    return this.transfers.list(
      businessId,
      {
        status: query.status,
        direction: query.direction,
        limit: p.limit,
        offset: p.offset,
      },
      req?.businessUser?.role,
    );
  }

  /** Outlets this one may move stock with by challan (names only). */
  @Get('partners')
  @ApiOkResponse({ type: TransferPartnersResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  async partners(
    @Param('businessId') businessId: string,
  ): Promise<TransferPartnersResponseDto> {
    return this.transfers.partnersOf(businessId);
  }

  /**
   * RX-10 "Other branches": one product's on-hand at the sibling outlets the
   * server picks (same entity, on coverage), quantities only. STAFF may ask
   * too: no cost or value is in it.
   */
  @Get('stock-elsewhere')
  @ApiOkResponse({ type: StockElsewhereResponseDto })
  @BusinessRoles(...STOCK_ELSEWHERE_READERS)
  stockElsewhere(
    @Param('businessId') businessId: string,
    @Query() query: StockElsewhereQueryDto,
  ): Promise<StockElsewhereResponseDto> {
    return this.transfers.stockElsewhere(businessId, query);
  }

  @Post()
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateTransferDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return this.transfers.create(businessId, dto, actorOf(session, req));
  }

  /**
   * RX-11: transfer invoices received here in a range, with the input tax
   * credit booked (managers and accountant: it carries values).
   */
  @Get('inward-register')
  @ApiOkResponse({ type: TransferInwardRegisterResponseDto })
  @BusinessRoles(...TRANSFER_READERS)
  async inwardRegister(
    @Param('businessId') businessId: string,
    @Query() query: TransferRegisterQueryDto,
    @Req() req: InventoryRequest,
  ): Promise<TransferInwardRegisterResponseDto> {
    return {
      rows: await this.transfers.inwardRegister(
        businessId,
        query,
        req?.businessUser?.role ?? null,
      ),
    };
  }

  @Get(':id')
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_READERS)
  async get(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return {
      transfer: await this.transfers.get(
        businessId,
        id,
        req?.businessUser?.role,
      ),
    };
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  approve(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: TransferActionDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return this.transfers.approve(businessId, id, dto, actorOf(session, req));
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  cancel(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: CancelTransferDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return this.transfers.cancel(businessId, id, dto, actorOf(session, req));
  }

  @Post(':id/dispatch')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  dispatch(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: DispatchTransferDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return this.transfers.dispatch(businessId, id, dto, actorOf(session, req));
  }

  @Post(':id/receive')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  receive(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ReceiveTransferDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return this.transfers.receive(businessId, id, dto, actorOf(session, req));
  }

  /**
   * RX-11: the source issues the credit note for pieces an invoice transfer
   * closed short of (its own `credit_note` series).
   */
  @Post(':id/credit-note')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: StockTransferResponseDto })
  @BusinessRoles(...TRANSFER_MANAGERS)
  creditNote(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: TransferActionDto,
    @Session() session: UserSession,
    @Req() req: InventoryRequest,
  ): Promise<StockTransferResponseDto> {
    return this.transfers.issueCreditNote(
      businessId,
      id,
      dto,
      actorOf(session, req),
    );
  }

  /** RX-11: the tax invoice of a transfer to another GSTIN (Rule 46). */
  @Get(':id/invoice.pdf')
  @BusinessRoles(...TRANSFER_READERS)
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async invoicePdf(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Res() res: PdfResponse,
    @Req() req: InventoryRequest,
  ) {
    return sendPdf(
      res,
      await this.transfers.taxDocPdf(
        businessId,
        id,
        'invoice',
        req?.businessUser?.role ?? null,
      ),
    );
  }

  /** RX-11: the credit note for short pieces (Rule 53). */
  @Get(':id/credit-note.pdf')
  @BusinessRoles(...TRANSFER_READERS)
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async creditNotePdf(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Res() res: PdfResponse,
    @Req() req: InventoryRequest,
  ) {
    return sendPdf(
      res,
      await this.transfers.taxDocPdf(
        businessId,
        id,
        'credit_note',
        req?.businessUser?.role ?? null,
      ),
    );
  }

  /** The Rule 55 delivery challan (prints values: managers and accountant). */
  @Get(':id/challan.pdf')
  @BusinessRoles(...TRANSFER_READERS)
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  async challan(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Res() res: PdfResponse,
  ) {
    const { buffer, filename } = await this.transfers.challanPdf(
      businessId,
      id,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length.toString(),
      'Cache-Control': 'private, no-store',
    });
    return res.send(buffer);
  }
}

function sendPdf(
  res: PdfResponse,
  { buffer, filename }: { buffer: Buffer; filename: string },
) {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': buffer.length.toString(),
    'Cache-Control': 'private, no-store',
  });
  return res.send(buffer);
}
