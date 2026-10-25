import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
import { EinvoiceService } from './einvoice.service';
import { EinvoiceDeadlineService } from './einvoice-deadline.service';
import {
  EINVOICE_BULK_ROLES,
  EinvoiceDocumentsService,
} from './einvoice-documents.service';
import { EinvoiceFileInterceptor } from './einvoice-file.interceptor';
import {
  BusinessRoles,
  RequireBusinessFeature,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  EinvoiceDeadlineResponseDto,
  RecordIrnDto,
  RecordIrnResponseDto,
} from '../dto/einvoice-deadline.dto';
import {
  EinvoiceCancelDto,
  EinvoiceCancelListResponseDto,
  EinvoiceCancelResponseDto,
  EinvoiceDocumentsResponseDto,
  EinvoiceExportDto,
  EinvoiceExportResponseDto,
  EinvoiceImportFileDto,
  EinvoiceImportResponseDto,
  EinvoiceOrderStatusResponseDto,
  EinvoiceRangeQueryDto,
} from '../dto/einvoice-bulk.dto';

/** TAX-3: who reads the deadline list and records an IRN (GST page roles). */
const EINVOICE_DEADLINE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
];

@Controller('business/:businessId/tax/einvoice')
@UsePipes(new ValidationPipe({ transform: true }))
export class EinvoiceController {
  constructor(
    private readonly einvoiceService: EinvoiceService,
    private readonly deadlineService: EinvoiceDeadlineService,
    private readonly documents: EinvoiceDocumentsService,
  ) {}

  /**
   * TAX-3: B2B invoices with no IRN yet, near or past the e-invoice
   * portal's 30-day reporting limit (Finance › GST badge). Empty unless
   * e-invoicing is on and the AATO band is ₹10 crore or more.
   */
  @Get('deadlines')
  @BusinessRoles(...EINVOICE_DEADLINE_ROLES)
  @ApiOkResponse({ type: EinvoiceDeadlineResponseDto })
  async getDeadlines(
    @Param('businessId') businessId: string,
  ): Promise<EinvoiceDeadlineResponseDto> {
    return { deadlines: await this.deadlineService.summary(businessId) };
  }

  /**
   * Record the IRN the e-invoice portal issued for one B2B invoice (with
   * its acknowledgement and signed QR when at hand): the order becomes
   * `generated`, which clears its TAX-3 alert. 409
   * `EINVOICE_NOT_B2B_INVOICE` for any other order.
   */
  @Post('irn/:orderId')
  @BusinessRoles(...EINVOICE_DEADLINE_ROLES)
  @ApiOkResponse({ type: RecordIrnResponseDto })
  async recordIrn(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
    @Body() dto: RecordIrnDto,
    @Session() session: UserSession,
  ): Promise<RecordIrnResponseDto> {
    return {
      einvoice: await this.documents.recordIrn(
        businessId,
        orderId,
        dto,
        session.user.id,
      ),
    };
  }

  // ── RX-24: manual bulk upload ──────────────────────────────────────────

  /**
   * B2B invoices and credit notes in the range on this business's GSTIN
   * (and the caller's other outlets on it), with status and what keeps each
   * out of the IRP file. No buyer names or GSTINs.
   */
  @Get('bulk/documents')
  @BusinessRoles(...EINVOICE_BULK_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EinvoiceDocumentsResponseDto })
  async bulkDocuments(
    @Param('businessId') businessId: string,
    @Query() q: EinvoiceRangeQueryDto,
    @Session() session: UserSession,
  ): Promise<EinvoiceDocumentsResponseDto> {
    return this.documents.documents(businessId, session.user.id, q);
  }

  /**
   * The IRP bulk-upload JSON for up to 100 ready documents (oldest first);
   * they become `exported`. 409 `EINVOICE_NOTHING_TO_EXPORT` when none is
   * ready.
   */
  @Post('bulk/export')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EINVOICE_BULK_ROLES)
  @RequireBusinessFeature('einvoice')
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @ApiOkResponse({ type: EinvoiceExportResponseDto })
  async bulkExport(
    @Param('businessId') businessId: string,
    @Body() dto: EinvoiceExportDto,
    @Session() session: UserSession,
  ): Promise<EinvoiceExportResponseDto> {
    return this.documents.exportBulk(businessId, session.user.id, dto);
  }

  /**
   * Import the portal's response (JSON, CSV or XLSX): IRN, acknowledgement
   * and signed QR per document, refusals and cancellations. Idempotent; each
   * row reports its own outcome.
   */
  @Post('bulk/import')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EINVOICE_BULK_ROLES)
  @RequireBusinessFeature('einvoice')
  @Throttle({ long: { ttl: 60000, limit: 20 } })
  @UseInterceptors(EinvoiceFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: EinvoiceImportFileDto })
  @ApiOkResponse({ type: EinvoiceImportResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'EINVOICE_IMPORT_TOO_LARGE' })
  async bulkImport(
    @Param('businessId') businessId: string,
    @UploadedFile()
    file: { buffer: Buffer; originalname?: string; size?: number } | undefined,
    @Session() session: UserSession,
  ): Promise<EinvoiceImportResponseDto> {
    return this.documents.importResponse(businessId, session.user.id, file);
  }

  /** The IRNs marked for cancellation, as the IRP cancel body per IRN. */
  @Get('bulk/cancel-list')
  @BusinessRoles(...EINVOICE_BULK_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EinvoiceCancelListResponseDto })
  async cancelList(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<EinvoiceCancelListResponseDto> {
    return this.documents.cancelList(businessId, session.user.id);
  }

  /**
   * Mark a document's IRN for cancellation (within 24 h of its
   * acknowledgement; 409 `EINVOICE_CANCEL_WINDOW_CLOSED` after).
   */
  @Post('documents/:documentId/cancel')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...EINVOICE_BULK_ROLES)
  @RequireBusinessFeature('einvoice')
  @ApiOkResponse({ type: EinvoiceCancelResponseDto })
  async cancel(
    @Param('businessId') businessId: string,
    @Param('documentId') documentId: string,
    @Body() dto: EinvoiceCancelDto,
    @Session() session: UserSession,
  ): Promise<EinvoiceCancelResponseDto> {
    return this.documents.requestCancel(
      businessId,
      session.user.id,
      documentId,
      dto,
    );
  }

  /**
   * Generate an e-way bill for a delivery order above Rs 50,000.
   * Requires MANAGER+ role.
   */
  @Post('eway-bill/:orderId')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  )
  async generateEwayBill(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ) {
    const result = await this.einvoiceService.generateEwayBill(
      businessId,
      orderId,
    );
    return { einvoice: result };
  }

  /** The e-invoice state of one order: IRN, acknowledgement, cancel window. */
  @Get('status/:orderId')
  @BusinessRoles(...EINVOICE_DEADLINE_ROLES)
  @ApiOkResponse({ type: EinvoiceOrderStatusResponseDto })
  async getStatus(
    @Param('businessId') businessId: string,
    @Param('orderId') orderId: string,
  ): Promise<EinvoiceOrderStatusResponseDto> {
    return {
      einvoice: await this.documents.orderStatus(businessId, orderId),
    };
  }
}
