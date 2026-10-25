import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  EWAY_BILL_CHANNELS,
  EWAY_BILL_DOC_TYPES,
  EWAY_BILL_DOCUMENT_STATUSES,
  EWAY_BILL_IMPORT_OUTCOMES,
  EWAY_BILL_IMPORT_ROW_ERRORS,
  EWAY_BILL_MAX_DISTANCE_KM,
  EWAY_BILL_PROBLEMS,
  EWAY_BILL_SOURCE_KINDS,
} from '@ocopus/domain';

/**
 * RX-25: e-way bill by manual bulk upload (docs/tax/eway-bill-bulk.md). The
 * screen lists document numbers, dates, values, statuses and the transport
 * details the owner typed; never a buyer's name, GSTIN or address (those go
 * only into the downloaded file).
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

export class EwayBillRangeQueryDto {
  /** First day, business calendar (`YYYY-MM-DD`). */
  @IsString()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @IsString()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to: string;
}

export class EwayBillDocumentsQueryDto extends EwayBillRangeQueryDto {
  /** Also list B2B invoices below the threshold (to opt one in). */
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  all?: boolean;
}

export class EwayBillExportDto extends EwayBillRangeQueryDto {
  /** Also put documents already in an earlier file (no number yet) in this one. */
  @IsOptional()
  @IsBoolean()
  includeExported?: boolean;
}

export class EwayBillTransportDto {
  /** Approximate distance in km, 0–4,000 (0 = the portal computes it from the PINs). */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(EWAY_BILL_MAX_DISTANCE_KM)
  distanceKm: number;

  /** 1 road, 2 rail, 3 air, 4 ship. */
  @IsIn(['1', '2', '3', '4'])
  @ApiProperty({ enum: ['1', '2', '3', '4'] })
  mode: '1' | '2' | '3' | '4';

  @IsOptional()
  @IsString()
  @MaxLength(20)
  vehicleNo?: string | null;

  /** R regular, O over-dimensional cargo. */
  @IsOptional()
  @IsIn(['R', 'O'])
  @ApiProperty({ enum: ['R', 'O'], required: false, nullable: true })
  vehicleType?: 'R' | 'O' | null;

  /** The transporter's GSTIN or TRANSIN (15 characters). */
  @IsOptional()
  @IsString()
  @MaxLength(15)
  transporterId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  transporterName?: string | null;

  /** LR / RR / airway bill number. */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  transDocNo?: string | null;

  @IsOptional()
  @IsString()
  @Matches(DAY, { message: 'transDocDate must be YYYY-MM-DD' })
  transDocDate?: string | null;

  /** After the number exists: 1 break down, 2 transhipment, 3 others, 4 first time. */
  @IsOptional()
  @IsIn(['1', '2', '3', '4'])
  @ApiProperty({ enum: ['1', '2', '3', '4'], required: false, nullable: true })
  partBReason?: '1' | '2' | '3' | '4' | null;
}

export class EwayBillCancelDto {
  /** Portal reason: 1 duplicate, 2 order cancelled, 3 data entry mistake, 4 others. */
  @IsIn(['1', '2', '3', '4'])
  @ApiProperty({ enum: ['1', '2', '3', '4'] })
  reason: '1' | '2' | '3' | '4';

  /** A short remark for the portal (no phone numbers or emails). */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  remark?: string;
}

export class EwayBillManualDto {
  /** The 12-digit number the portal issued. */
  @IsString()
  @MaxLength(20)
  ewbNo: string;

  /** When the portal generated it (ISO). */
  @IsOptional()
  @IsString()
  ewbDate?: string | null;

  /** Its validity end (ISO), when it has Part-B. */
  @IsOptional()
  @IsString()
  validUntil?: string | null;
}

export class EwayBillImportFileDto {
  /** The e-way bill portal's result file (JSON, CSV or XLSX), up to 5 MB. */
  @ApiProperty({ type: 'string', format: 'binary' })
  file: unknown;
}

export class EwayBillOutletDto {
  id: string;
  name: string;
}

export class EwayBillTransportViewDto {
  @ApiProperty({ enum: ['1', '2', '3', '4'] })
  mode: string;
  vehicleNo?: string | null;
  @ApiProperty({ enum: ['R', 'O'], required: false, nullable: true })
  vehicleType?: string | null;
  transporterId?: string | null;
  transporterName?: string | null;
  transDocNo?: string | null;
  transDocDate?: string | null;
}

export class EwayBillDocumentDto {
  outletId: string;
  outletName: string;
  @ApiProperty({ enum: EWAY_BILL_SOURCE_KINDS })
  sourceKind: string;
  sourceId: string;
  orderId: string | null;
  @ApiProperty({ enum: EWAY_BILL_DOC_TYPES })
  docType: string;
  docNumber: string;
  /** `YYYY-MM-DD`. */
  docDate: string;
  /** The document's value (invoice total). */
  value: number;
  /** The goods value that counts toward the threshold. */
  consignmentValue: number;
  /** Above the state's threshold. */
  required: boolean;
  interState: boolean;
  /** The threshold applied (null: none within this state). */
  threshold: number | null;
  /** The state requires it only for notified goods: check. */
  checkNotifiedGoods: boolean;
  /** The state rule applied, in words. */
  ruleNote: string | null;
  @ApiProperty({ enum: EWAY_BILL_CHANNELS })
  channel: string;
  /** IRP channel: the IRN exists, so generate by IRN on the portal. */
  byIrn: boolean;
  /** The order was cancelled after its e-way bill: cancel the bill too. */
  orderCancelled: boolean;
  @ApiProperty({ enum: ['pending', ...EWAY_BILL_DOCUMENT_STATUSES] })
  status: string;
  documentId: string | null;
  ewbNo: string | null;
  ewbDate: Date | null;
  validUntil: Date | null;
  distanceKm: number | null;
  @ApiProperty({ type: EwayBillTransportViewDto, nullable: true })
  transport: EwayBillTransportViewDto | null;
  /** A vehicle change waits for the Part-B file. */
  partBPending: boolean;
  partBReason: string | null;
  /** The portal's refusal, for `failed`. */
  lastError: string | null;
  /** Inside the portal's 24-hour cancel window. */
  cancellable: boolean;
  @ApiProperty({ enum: EWAY_BILL_PROBLEMS, isArray: true })
  problems: string[];
}

export class EwayBillDocumentCountsDto {
  pending: number;
  draft: number;
  exported: number;
  generated: number;
  failed: number;
  cancel_requested: number;
  cancelled: number;
  /** Waiting and ready for the file. */
  ready: number;
  /** Waiting but held back. */
  blocked: number;
  /** Vehicle changes waiting for the Part-B file. */
  partB: number;
}

export class EwayBillDocumentsResponseDto {
  gstin: string;
  /** The GSTIN is on e-invoicing: B2B bills go with the IRN. */
  einvoicing: boolean;
  @ApiProperty({ type: [EwayBillOutletDto] })
  outlets: EwayBillOutletDto[];
  from: string;
  to: string;
  @ApiProperty({ type: [EwayBillDocumentDto] })
  documents: EwayBillDocumentDto[];
  counts: EwayBillDocumentCountsDto;
}

export class EwayBillTransportResponseDto {
  id: string;
  @ApiProperty({ enum: EWAY_BILL_DOCUMENT_STATUSES })
  status: string;
  partBPending: boolean;
}

export class EwayBillExportResponseDto {
  fileName: string;
  documentCount: number;
  remaining: number;
  blocked: number;
  documentIds: string[];
  /** The portal's bulk JSON `{ version, billLists }`. Save as is. */
  @ApiProperty({ type: 'object', additionalProperties: true })
  file: Record<string, unknown>;
}

export class EwayBillPartBExportResponseDto {
  fileName: string;
  documentCount: number;
  documentIds: string[];
  /** The portal's bulk vehicle-update JSON `{ version, userGstin, vehicleUpdts }`. */
  @ApiProperty({ type: 'object', additionalProperties: true })
  file: Record<string, unknown>;
}

export class EwayBillImportCountsDto {
  generated: number;
  updated: number;
  unchanged: number;
  cancelled: number;
  failed: number;
  error: number;
}

export class EwayBillImportRowDto {
  row: number;
  docNumber: string | null;
  @ApiProperty({ enum: EWAY_BILL_DOC_TYPES, nullable: true })
  docType: string | null;
  @ApiProperty({ enum: EWAY_BILL_IMPORT_OUTCOMES })
  outcome: string;
  @ApiProperty({ enum: EWAY_BILL_IMPORT_ROW_ERRORS, nullable: true })
  error: string | null;
  documentId: string | null;
}

export class EwayBillImportResponseDto {
  rows: number;
  counts: EwayBillImportCountsDto;
  @ApiProperty({ type: [EwayBillImportRowDto] })
  results: EwayBillImportRowDto[];
}

export class EwayBillCancelResponseDto {
  id: string;
  @ApiProperty({ enum: ['cancel_requested'] })
  status: 'cancel_requested';
  cancellableUntil: string;
}

export class EwayBillCancelledResponseDto {
  id: string;
  @ApiProperty({ enum: ['cancelled'] })
  status: 'cancelled';
}

export class EwayBillCancelListDocumentDto {
  id: string;
  outletId: string;
  @ApiProperty({ enum: EWAY_BILL_DOC_TYPES })
  docType: string;
  docNumber: string;
  ewbNo: string;
  cancellableUntil: string | null;
  stillCancellable: boolean;
}

export class EwayBillCancelBodyDto {
  ewbNo: number;
  cancelRsnCode: number;
  cancelRmrk: string;
}

export class EwayBillCancelListResponseDto {
  gstin: string;
  @ApiProperty({ type: [EwayBillCancelListDocumentDto] })
  documents: EwayBillCancelListDocumentDto[];
  /** The portal's cancel body per e-way bill. */
  @ApiProperty({ type: [EwayBillCancelBodyDto] })
  file: EwayBillCancelBodyDto[];
}

export class EwayBillManualResponseDto {
  id: string;
  ewbNo: string;
  @ApiProperty({ enum: ['generated'] })
  status: 'generated';
}

export class EwayBillOrderDocumentDto {
  id: string;
  @ApiProperty({ enum: EWAY_BILL_DOCUMENT_STATUSES })
  status: string;
  @ApiProperty({ enum: EWAY_BILL_CHANNELS })
  channel: string;
  ewbNo: string | null;
  ewbDate: Date | null;
  validUntil: Date | null;
  distanceKm: number | null;
  partBPending: boolean;
  lastError: string | null;
  cancellable: boolean;
}

export class EwayBillOrderStatusDto {
  id: string;
  /** The portal's number on the order (an old simulated one reads null). */
  ewayBillNumber: string | null;
  @ApiProperty({ type: EwayBillOrderDocumentDto, nullable: true })
  document: EwayBillOrderDocumentDto | null;
}

export class EwayBillOrderStatusResponseDto {
  ewayBill: EwayBillOrderStatusDto;
}
