import { ApiProperty } from '@nestjs/swagger';
import {
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/**
 * TAX-3 e-invoice deadline (docs/tax/einvoice-deadline.md): the Finance ›
 * GST badge and list, and recording the IRN the portal returned. Counts,
 * invoice numbers and dates only: never a buyer, GSTIN or amount.
 */

export class EinvoiceDeadlineInvoiceDto {
  orderId: string;
  invoiceNumber: string | null;
  orderNumber: string;
  @ApiProperty({ enum: ['pending', 'failed'] })
  status: string;
  /** Document date, business calendar (`YYYY-MM-DD`). */
  taxDate: string;
  /** Last day the e-invoice portal takes it. */
  lastDay: string;
  /** Days left after today (0 = today is the last day; negative = missed). */
  daysLeft: number;
  @ApiProperty({ enum: ['ok', 'warn', 'expired'] })
  stage: 'ok' | 'warn' | 'expired';
}

export class EinvoiceDeadlineSummaryDto {
  /** The 30-day limit applies (e-invoicing on, AATO ₹10 crore or more). */
  applies: boolean;
  @ApiProperty({
    enum: ['under_5cr', '5cr_to_10cr', '10cr_plus'],
    nullable: true,
  })
  aatoBand: 'under_5cr' | '5cr_to_10cr' | '10cr_plus' | null;
  reportingDeadlineDays: number;
  warnAfterDays: number;
  /** Business-calendar day of these figures. */
  today: string;
  /** In the warning window and still reportable (the badge). */
  warn: number;
  /** Past the deadline. */
  expired: number;
  /** Every unreported B2B invoice in the window. */
  pending: number;
  @ApiProperty({ type: [EinvoiceDeadlineInvoiceDto] })
  invoices: EinvoiceDeadlineInvoiceDto[];
}

export class EinvoiceDeadlineResponseDto {
  deadlines: EinvoiceDeadlineSummaryDto;
}

export class RecordIrnDto {
  /** The 64-character IRN the e-invoice portal returned. */
  @IsString()
  @Matches(/^\s*[0-9A-Fa-f]{64}\s*$/, {
    message: 'irn must be the 64-character code from the e-invoice portal',
  })
  irn: string;

  /** The portal's acknowledgement number, if at hand. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  ackNo?: string;

  /** RX-24: the acknowledgement date-time (ISO 8601), if at hand. */
  @IsOptional()
  @IsISO8601()
  ackDate?: string;

  /**
   * RX-24: the signed QR code (the JWT string) the portal shows, so the
   * invoice prints it. Stored encrypted.
   */
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  signedQrCode?: string;
}

export class RecordIrnResultDto {
  id: string;
  irn: string;
  @ApiProperty({ enum: ['generated'] })
  einvoiceStatus: 'generated';
}

export class RecordIrnResponseDto {
  einvoice: RecordIrnResultDto;
}
