import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  EWAY_BILL_FILE_ROLES,
  EWAY_BILL_ROLES,
  EwayBillService,
} from './eway-bill.service';
import { EwayBillFileInterceptor } from './eway-bill-file.interceptor';
import {
  EwayBillCancelDto,
  EwayBillCancelListResponseDto,
  EwayBillCancelResponseDto,
  EwayBillCancelledResponseDto,
  EwayBillDocumentsQueryDto,
  EwayBillDocumentsResponseDto,
  EwayBillExportDto,
  EwayBillExportResponseDto,
  EwayBillImportFileDto,
  EwayBillImportResponseDto,
  EwayBillManualDto,
  EwayBillManualResponseDto,
  EwayBillOrderStatusResponseDto,
  EwayBillPartBExportResponseDto,
  EwayBillTransportDto,
  EwayBillTransportResponseDto,
} from '../dto/eway-bill.dto';

/** Who reads one order's e-way bill (the order page; GST page roles). */
const EWAY_BILL_READ_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

/**
 * RX-25: e-way bill by manual bulk upload (Finance › GST › E-way bill).
 * The `einvoice` feature ("E-invoice and e-way bill"). The documents, the
 * portal files and the import are MANAGER+ and ACCOUNTANT (QA-F3 ACC-2);
 * transport details, a hand-keyed number and cancelling stay MANAGER+; the
 * one-order status is open to the GST page roles.
 */
@Controller('business/:businessId/tax/eway-bill')
@UsePipes(new ValidationPipe({ transform: true }))
export class EwayBillController {
  constructor(private readonly ewayBills: EwayBillService) {}

  /**
   * Invoices on this GSTIN (and the caller's other outlets on it) that move
   * goods above the state threshold (`all=true`: every B2B invoice), with
   * the threshold applied, status, transport and what blocks each. No buyer
   * names, GSTINs or addresses.
   */
  @Get('bulk/documents')
  @BusinessRoles(...EWAY_BILL_FILE_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EwayBillDocumentsResponseDto })
  async documents(
    @Param('businessId') businessId: string,
    @Query() q: EwayBillDocumentsQueryDto,
    @Session() session: UserSession,
  ): Promise<EwayBillDocumentsResponseDto> {
    return this.ewayBills.documents(businessId, session.user.id, q);
  }

  /**
   * Save one document's transport details (distance, mode, vehicle,
   * transporter, transport document). After the number exists a vehicle
   * change waits for the Part-B file. 400 `EWAY_BILL_TRANSPORT_INVALID`.
   */
  @Put('documents/:sourceKind/:sourceId/transport')
  @BusinessRoles(...EWAY_BILL_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EwayBillTransportResponseDto })
  async saveTransport(
    @Param('businessId') businessId: string,
    @Param('sourceKind') sourceKind: string,
    @Param('sourceId') sourceId: string,
    @Body() dto: EwayBillTransportDto,
    @Session() session: UserSession,
  ): Promise<EwayBillTransportResponseDto> {
    return this.ewayBills.saveTransport(
      businessId,
      session.user.id,
      sourceKind,
      sourceId,
      dto,
    );
  }

  /**
   * The portal's bulk-generation JSON for up to 100 ready documents (oldest
   * first); they become `exported`. 409 `EWAY_BILL_NOTHING_TO_EXPORT`.
   */
  @Post('bulk/export')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EWAY_BILL_FILE_ROLES)
  @RequireBusinessFeature('einvoice')
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @ApiOkResponse({ type: EwayBillExportResponseDto })
  async exportBulk(
    @Param('businessId') businessId: string,
    @Body() dto: EwayBillExportDto,
    @Session() session: UserSession,
  ): Promise<EwayBillExportResponseDto> {
    return this.ewayBills.exportBulk(businessId, session.user.id, dto);
  }

  /** The portal's bulk vehicle-update (Part-B) JSON for the vehicle changes waiting. */
  @Post('bulk/part-b-export')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EWAY_BILL_FILE_ROLES)
  @RequireBusinessFeature('einvoice')
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @ApiOkResponse({ type: EwayBillPartBExportResponseDto })
  async exportPartB(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<EwayBillPartBExportResponseDto> {
    return this.ewayBills.exportPartB(businessId, session.user.id);
  }

  /**
   * Import the portal's result (JSON, CSV or XLSX): number, date and
   * validity per document, refusals, cancellations, Part-B validity.
   * Idempotent; each row reports its own outcome.
   */
  @Post('bulk/import')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EWAY_BILL_FILE_ROLES)
  @RequireBusinessFeature('einvoice')
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @UseInterceptors(EwayBillFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: EwayBillImportFileDto })
  @ApiOkResponse({ type: EwayBillImportResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'EWAY_BILL_IMPORT_TOO_LARGE' })
  async importResponse(
    @Param('businessId') businessId: string,
    @UploadedFile()
    file: { buffer: Buffer; originalname?: string; size?: number } | undefined,
    @Session() session: UserSession,
  ): Promise<EwayBillImportResponseDto> {
    return this.ewayBills.importResponse(businessId, session.user.id, file);
  }

  /** The bills marked for cancellation, as the portal's cancel body per bill. */
  @Get('bulk/cancel-list')
  @BusinessRoles(...EWAY_BILL_FILE_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EwayBillCancelListResponseDto })
  async cancelList(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<EwayBillCancelListResponseDto> {
    return this.ewayBills.cancelList(businessId, session.user.id);
  }

  /**
   * Mark a bill for cancellation (within 24 h of generation; 409
   * `EWAY_BILL_CANCEL_WINDOW_CLOSED` after).
   */
  @Post('documents/:documentId/cancel')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EWAY_BILL_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EwayBillCancelResponseDto })
  async cancel(
    @Param('businessId') businessId: string,
    @Param('documentId') documentId: string,
    @Body() dto: EwayBillCancelDto,
    @Session() session: UserSession,
  ): Promise<EwayBillCancelResponseDto> {
    return this.ewayBills.requestCancel(
      businessId,
      session.user.id,
      documentId,
      dto,
    );
  }

  /** The owner cancelled it on the portal: mark it cancelled. */
  @Post('documents/:documentId/cancelled')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EWAY_BILL_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EwayBillCancelledResponseDto })
  async confirmCancelled(
    @Param('businessId') businessId: string,
    @Param('documentId') documentId: string,
    @Session() session: UserSession,
  ): Promise<EwayBillCancelledResponseDto> {
    return this.ewayBills.confirmCancelled(
      businessId,
      session.user.id,
      documentId,
    );
  }

  /**
   * Record a number keyed on the portal for one of this business's invoices
   * (replaces the simulated e-way bill). 409 `EWAY_BILL_NUMBER_TAKEN`.
   */
  @Post('manual/:sourceKind/:sourceId')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EWAY_BILL_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EwayBillManualResponseDto })
  async recordManual(
    @Param('businessId') businessId: string,
    @Param('sourceKind') sourceKind: string,
    @Param('sourceId') sourceId: string,
    @Body() dto: EwayBillManualDto,
    @Session() session: UserSession,
  ): Promise<EwayBillManualResponseDto> {
    return this.ewayBills.recordManual(
      businessId,
      session.user.id,
      sourceKind,
      sourceId,
      dto,
    );
  }

  /** One order's e-way bill: number, validity, status. */
  @Get('status/:orderId')
  @BusinessRoles(...EWAY_BILL_READ_ROLES)
  @ApiOkResponse({ type: EwayBillOrderStatusResponseDto })
  async status(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ): Promise<EwayBillOrderStatusResponseDto> {
    return { ewayBill: await this.ewayBills.orderStatus(businessId, orderId) };
  }
}
