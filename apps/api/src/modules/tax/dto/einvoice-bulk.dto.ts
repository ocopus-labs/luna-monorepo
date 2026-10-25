import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  EINVOICE_DOC_TYPES,
  EINVOICE_DOCUMENT_STATUSES,
  EINVOICE_IMPORT_OUTCOMES,
  EINVOICE_IMPORT_ROW_ERRORS,
  EINVOICE_PROBLEMS,
  EINVOICE_SOURCE_KINDS,
} from '@ocopus/domain';

/**
 * RX-24: e-invoice by manual bulk upload (docs/tax/einvoice-bulk.md). The
 * screen lists document numbers, dates, values and statuses; never a buyer's
 * name or GSTIN (those go only into the downloaded file).
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class EinvoiceRangeQueryDto {
  /** First day, business calendar (`YYYY-MM-DD`). */
  @IsString()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @IsString()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to: string;
}

export class EinvoiceExportDto extends EinvoiceRangeQueryDto {
  /** Also put documents already in an earlier file (no IRN yet) in this one. */
  @IsOptional()
  @IsBoolean()
  includeExported?: boolean;
}

export class EinvoiceCancelDto {
  /** IRP reason: 1 duplicate, 2 data entry mistake, 3 order cancelled, 4 other. */
  @IsIn(['1', '2', '3', '4'])
  @ApiProperty({ enum: ['1', '2', '3', '4'] })
  reason: '1' | '2' | '3' | '4';

  /** A short remark for the portal (no phone numbers or emails). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  remark?: string;
}

export class EinvoiceImportFileDto {
  /** The IRP response file (JSON, CSV or XLSX), up to 5 MB. */
  @ApiProperty({ type: 'string', format: 'binary' })
  file: unknown;
}

export class EinvoiceOutletDto {
  id: string;
  name: string;
}

export class EinvoiceDocumentDto {
  outletId: string;
  outletName: string;
  @ApiProperty({ enum: EINVOICE_SOURCE_KINDS })
  sourceKind: string;
  sourceId: string;
  orderId: string;
  @ApiProperty({ enum: EINVOICE_DOC_TYPES })
  docType: string;
  docNumber: string;
  /** `YYYY-MM-DD`. */
  docDate: string;
  /** The document's value (invoice total or credit note value). */
  value: number;
  @ApiProperty({ enum: ['pending', ...EINVOICE_DOCUMENT_STATUSES] })
  status: string;
  documentId: string | null;
  irn: string | null;
  ackNo: string | null;
  ackDate: Date | null;
  /** The portal's refusal, for `failed`. */
  lastError: string | null;
  /** What keeps it out of the bulk file. */
  @ApiProperty({ enum: EINVOICE_PROBLEMS, isArray: true })
  problems: string[];
}

export class EinvoiceDocumentCountsDto {
  pending: number;
  exported: number;
  generated: number;
  failed: number;
  cancel_requested: number;
  cancelled: number;
  /** Waiting and ready for the file. */
  ready: number;
  /** Waiting but held back by a problem. */
  blocked: number;
}

export class EinvoiceDocumentsResponseDto {
  gstin: string;
  @ApiProperty({ type: [EinvoiceOutletDto] })
  outlets: EinvoiceOutletDto[];
  from: string;
  to: string;
  @ApiProperty({ type: [EinvoiceDocumentDto] })
  documents: EinvoiceDocumentDto[];
  counts: EinvoiceDocumentCountsDto;
}

export class EinvoiceExportResponseDto {
  fileName: string;
  documentCount: number;
  remaining: number;
  blocked: number;
  documentIds: string[];
  /** The IRP bulk-upload JSON: an array of INV-01 documents. Save as is. */
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  file: Record<string, unknown>[];
}

export class EinvoiceImportCountsDto {
  generated: number;
  unchanged: number;
  cancelled: number;
  failed: number;
  error: number;
}

export class EinvoiceImportRowDto {
  row: number;
  docNumber: string | null;
  @ApiProperty({ enum: EINVOICE_DOC_TYPES, nullable: true })
  docType: string | null;
  @ApiProperty({ enum: EINVOICE_IMPORT_OUTCOMES })
  outcome: string;
  @ApiProperty({ enum: EINVOICE_IMPORT_ROW_ERRORS, nullable: true })
  error: string | null;
  documentId: string | null;
}

export class EinvoiceImportResponseDto {
  rows: number;
  counts: EinvoiceImportCountsDto;
  @ApiProperty({ type: [EinvoiceImportRowDto] })
  results: EinvoiceImportRowDto[];
}

export class EinvoiceCancelResponseDto {
  id: string;
  @ApiProperty({ enum: ['cancel_requested'] })
  status: 'cancel_requested';
  cancellableUntil: string;
}

export class EinvoiceCancelListDocumentDto {
  id: string;
  outletId: string;
  @ApiProperty({ enum: EINVOICE_DOC_TYPES })
  docType: string;
  docNumber: string;
  irn: string;
  cancellableUntil: string | null;
  stillCancellable: boolean;
}

export class EinvoiceCancelBodyDto {
  Irn: string;
  CnlRsn: string;
  CnlRem: string;
}

export class EinvoiceCancelListResponseDto {
  gstin: string;
  @ApiProperty({ type: [EinvoiceCancelListDocumentDto] })
  documents: EinvoiceCancelListDocumentDto[];
  /** The IRP cancel body per IRN. */
  @ApiProperty({ type: [EinvoiceCancelBodyDto] })
  file: EinvoiceCancelBodyDto[];
}

export class EinvoiceOrderDocumentDto {
  id: string;
  @ApiProperty({ enum: EINVOICE_DOCUMENT_STATUSES })
  status: string;
  ackNo: string | null;
  ackDate: Date | null;
  /** A signed QR is stored (printed on the invoice). */
  signedQr: boolean;
  lastError: string | null;
  /** Still inside the IRP's 24-hour cancel window. */
  cancellable: boolean;
}

export class EinvoiceOrderStatusDto {
  id: string;
  irn: string | null;
  irnGeneratedAt: Date | null;
  ewayBillNumber: string | null;
  einvoiceStatus: string | null;
  @ApiProperty({ type: EinvoiceOrderDocumentDto, nullable: true })
  document: EinvoiceOrderDocumentDto | null;
}

export class EinvoiceOrderStatusResponseDto {
  einvoice: EinvoiceOrderStatusDto;
}
