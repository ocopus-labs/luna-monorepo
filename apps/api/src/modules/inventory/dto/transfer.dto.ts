import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  TRANSFER_PARTNER_BLOCKS,
  STOCK_TRANSFER_MAX_LINES,
  STOCK_TRANSFER_NOTE_MAX,
  STOCK_TRANSFER_STATUSES,
  type StockTransferStatus,
} from '@ocopus/domain';

// ── Requests ──────────────────────────────────────────────────────────

/**
 * One line of a new transfer: a catalog product (and variant), resolved to
 * the source outlet's stock item through its stock link (CAT-9), or the
 * source's stock item itself. Quantity in that item's base unit (pc/g/ml).
 */
export class CreateTransferLineDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  catalogItemId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  variantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  inventoryItemId?: string;

  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.001)
  @Max(1_000_000)
  @Type(() => Number)
  qty: number;
}

export class CreateTransferDto {
  /** The outlet stock leaves from. One of the two is the acting outlet. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  fromBusinessId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  toBusinessId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(STOCK_TRANSFER_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => CreateTransferLineDto)
  lines: CreateTransferLineDto[];

  @IsOptional()
  @IsString()
  @MaxLength(STOCK_TRANSFER_NOTE_MAX)
  note?: string;

  /** A retry with the same key returns the first transfer, never a second one. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  idempotencyKey: string;
}

/** Approve (source) or cancel (either side): the key makes a retry a no-op. */
export class TransferActionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  idempotencyKey: string;
}

export class CancelTransferDto extends TransferActionDto {
  @IsOptional()
  @IsString()
  @MaxLength(STOCK_TRANSFER_NOTE_MAX)
  reason?: string;
}

/** What actually goes on the van, per line (default: what was asked). */
export class DispatchTransferLineDto {
  @IsString()
  @IsNotEmpty()
  lineId: string;

  /** Base units; 0 = not sent this time (the line stays on the challan at 0). */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  qty: number;

  /**
   * RX-11, an inter-GSTIN transfer only: the HSN code for a line whose
   * product carries none (4, 6 or 8 digits). Ignored on a challan.
   */
  @IsOptional()
  @IsString()
  @Matches(/^(\d{4}|\d{6}|\d{8})$/)
  hsnCode?: string;

  /**
   * RX-11, an inter-GSTIN transfer only: the GST rate for the line, one of
   * the notified rates (0, 0.25, 1.5, 3, 5, 12, 18, 28, 40), for a line
   * whose product has no rate of its own (ignored when it has one: the
   * product's rate goes through the rate rules, e.g. the apparel slab).
   * Default: the business default through the rate rules. Audited.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(40)
  @Type(() => Number)
  gstRate?: number;
}

export class DispatchTransferDto extends TransferActionDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STOCK_TRANSFER_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => DispatchTransferLineDto)
  lines?: DispatchTransferLineDto[];

  /**
   * CQ-24: the sender confirms that lines with no stock item at the
   * destination go anyway (the receiver creates it on receipt). Without it
   * such a dispatch is refused 422 `TRANSFER_DEST_UNPLACEABLE`.
   */
  @IsOptional()
  @IsBoolean()
  createAtDestination?: boolean;
}

export class ReceiveTransferLineDto {
  @IsString()
  @IsNotEmpty()
  lineId: string;

  /** Good pieces that arrived now (base units); they go into stock. */
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  qtyReceived: number;

  /** Pieces that arrived damaged now: recorded and valued, kept out of stock. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(1_000_000)
  @Type(() => Number)
  qtyDamaged?: number;
}

export class ReceiveTransferDto extends TransferActionDto {
  @IsArray()
  @ArrayMaxSize(STOCK_TRANSFER_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => ReceiveTransferLineDto)
  lines: ReceiveTransferLineDto[];

  /**
   * Nothing more is coming: close the transfer now, recording what is still
   * missing as short. Without it, the transfer closes by itself once every
   * line is accounted for.
   */
  @IsOptional()
  @IsBoolean()
  close?: boolean;

  /**
   * CQ-24: a line with no stock item here gets one, made from the line
   * (name, SKU, base unit; cost from the transfer), at this outlet only.
   * Without it such a receive is refused 422 `TRANSFER_LINE_NO_STOCK_LINK`.
   */
  @IsOptional()
  @IsBoolean()
  createMissing?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(STOCK_TRANSFER_NOTE_MAX)
  note?: string;
}

export class TransferListQueryDto {
  @IsOptional()
  @IsIn(STOCK_TRANSFER_STATUSES)
  status?: StockTransferStatus;

  /** `out` = this outlet sends, `in` = it receives; default both. */
  @IsOptional()
  @IsIn(['in', 'out'])
  direction?: 'in' | 'out';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

// ── Responses ─────────────────────────────────────────────────────────

export class TransferOutletDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
}

export class TransferLineDto {
  @ApiProperty() id: string;
  @ApiProperty() lineNo: number;
  @ApiProperty() name: string;
  @ApiProperty() sku: string;
  @ApiProperty({ nullable: true, type: String }) hsnCode: string | null;
  @ApiProperty({ enum: ['g', 'ml', 'pc'] }) baseUnit: string;
  @ApiProperty({ nullable: true, type: String }) catalogItemId: string | null;
  @ApiProperty({ nullable: true, type: String }) variantId: string | null;
  /** The source's stock item (shown to the source only). */
  @ApiProperty({ nullable: true, type: String }) fromItemId: string | null;
  /** The destination's stock item (shown to the destination only). */
  @ApiProperty({ nullable: true, type: String }) toItemId: string | null;
  /**
   * CQ-24: the source's on hand of the line's stock item (base units, 3 dp),
   * to the source while it is requested or approved; null otherwise.
   */
  @ApiProperty({ nullable: true, type: String }) onHand: string | null;
  @ApiProperty({ description: 'Base units, 3 dp' }) qtyRequested: string;
  @ApiProperty({ nullable: true, type: String }) qtySent: string | null;
  @ApiProperty() qtyReceived: string;
  @ApiProperty() qtyDamaged: string;
  @ApiProperty() qtyShort: string;
  @ApiProperty() qtyExcess: string;
  /** ₹ per base unit at dispatch; null for roles that don't see cost. */
  @ApiProperty({ nullable: true, type: String }) unitCost: string | null;
  @ApiProperty({ nullable: true, type: String }) valueSent: string | null;
  @ApiProperty({ nullable: true, type: String }) valueReceived: string | null;
  @ApiProperty({ nullable: true, type: String }) valueShort: string | null;
  @ApiProperty({ nullable: true, type: String }) valueExcess: string | null;
  @ApiProperty({ nullable: true, type: String }) valueDamaged: string | null;
  /** Paisa from per-row rounding: sent = received + damaged + short − excess + rounding. */
  @ApiProperty({ nullable: true, type: String }) valueRounding: string | null;
  /** RX-11 (invoice transfer): the line's GST rate, `5.00` (cost roles). */
  @ApiProperty({ nullable: true, type: String }) gstRate: string | null;
  /** RX-11: taxable value on the invoice and its heads (cost roles). */
  @ApiProperty({ nullable: true, type: String }) taxableValue: string | null;
  @ApiProperty({ nullable: true, type: String }) cgst: string | null;
  @ApiProperty({ nullable: true, type: String }) sgst: string | null;
  @ApiProperty({ nullable: true, type: String }) igst: string | null;
  /** RX-11: the taxable value the credit note gives back for short pieces. */
  @ApiProperty({ nullable: true, type: String }) creditTaxable: string | null;
}

export class TransferReceiptDto {
  @ApiProperty() id: string;
  @ApiProperty() receivedAt: string;
  @ApiProperty({ nullable: true, type: String }) receivedByName: string | null;
  @ApiProperty() closes: boolean;
  @ApiProperty({ nullable: true, type: String }) value: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
}

/** RX-11: the credit note for pieces that never arrived. */
export class TransferCreditNoteDto {
  /** The destination closed short: a credit note is due (or issued). */
  @ApiProperty() due: boolean;
  @ApiProperty({ nullable: true, type: String }) number: string | null;
  @ApiProperty({ nullable: true, type: String }) date: string | null;
  @ApiProperty({ nullable: true, type: String }) taxableValue: string | null;
  @ApiProperty({ nullable: true, type: String }) cgst: string | null;
  @ApiProperty({ nullable: true, type: String }) sgst: string | null;
  @ApiProperty({ nullable: true, type: String }) igst: string | null;
  @ApiProperty({ nullable: true, type: String }) total: string | null;
}

/** RX-11: the destination's input tax credit on the invoice (on close). */
export class TransferItcDto {
  @ApiProperty({ nullable: true, type: String }) cgst: string | null;
  @ApiProperty({ nullable: true, type: String }) sgst: string | null;
  @ApiProperty({ nullable: true, type: String }) igst: string | null;
  @ApiProperty({ nullable: true, type: String }) total: string | null;
  /** When it was booked (the transfer closed); null = not yet. */
  @ApiProperty({ nullable: true, type: String }) bookedAt: string | null;
}

/**
 * RX-11: the tax invoice of an inter-GSTIN transfer (Schedule I para 2).
 * Number and date for every reader; amounts only for cost roles.
 */
export class TransferInvoiceDto {
  @ApiProperty() number: string;
  @ApiProperty() date: string;
  @ApiProperty({ enum: ['wac', 'cost_plus_10'] }) valuation: string;
  @ApiProperty({ enum: ['intra', 'inter'] }) supplyType: string;
  @ApiProperty({ nullable: true, type: String }) placeOfSupply: string | null;
  @ApiProperty() sellerGstin: string;
  @ApiProperty() buyerGstin: string;
  @ApiProperty({ nullable: true, type: String }) taxableValue: string | null;
  @ApiProperty({ nullable: true, type: String }) cgst: string | null;
  @ApiProperty({ nullable: true, type: String }) sgst: string | null;
  @ApiProperty({ nullable: true, type: String }) igst: string | null;
  @ApiProperty({ nullable: true, type: String }) total: string | null;
  @ApiProperty({ type: TransferCreditNoteDto })
  creditNote: TransferCreditNoteDto;
  /** Destination only (the source sees null). */
  @ApiProperty({ nullable: true, type: TransferItcDto })
  itc: TransferItcDto | null;
}

export class StockTransferDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: STOCK_TRANSFER_STATUSES }) status: string;
  /** Which end the acting outlet is. */
  @ApiProperty({ enum: ['source', 'destination'] }) side: string;
  @ApiProperty({ type: TransferOutletDto }) from: TransferOutletDto;
  @ApiProperty({ type: TransferOutletDto }) to: TransferOutletDto;
  @ApiProperty({ enum: ['source', 'destination'] }) createdBy: string;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ nullable: true, type: String }) challanNumber: string | null;
  @ApiProperty({ nullable: true, type: String }) challanDate: string | null;
  @ApiProperty({ nullable: true, type: String }) gstin: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty({ nullable: true, type: String }) approvedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) dispatchedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) closedAt: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelledAt: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason: string | null;
  @ApiProperty({ nullable: true, type: String }) valueSent: string | null;
  @ApiProperty({ nullable: true, type: String }) valueReceived: string | null;
  @ApiProperty({ nullable: true, type: String }) valueShort: string | null;
  @ApiProperty({ nullable: true, type: String }) valueExcess: string | null;
  @ApiProperty({ nullable: true, type: String }) valueDamaged: string | null;
  @ApiProperty({ nullable: true, type: String }) valueRounding: string | null;
  /** RX-11: `challan` (one GSTIN) or `invoice` (two GSTINs). */
  @ApiProperty({ enum: ['challan', 'invoice'] }) documentKind: string;
  @ApiProperty({ nullable: true, type: TransferInvoiceDto })
  invoice: TransferInvoiceDto | null;
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: [TransferLineDto] }) lines: TransferLineDto[];
  @ApiProperty({ type: [TransferReceiptDto] }) receipts: TransferReceiptDto[];
}

/** CQ-24: a line that wouldn't land at the destination as things stand. */
export class TransferUnreadyLineDto {
  @ApiProperty() lineId: string;
  @ApiProperty() name: string;
  @ApiProperty() sku: string;
  /** `missing`: no stock item there; `unit_mismatch`; `not_tracked`. */
  @ApiProperty({ enum: ['missing', 'unit_mismatch', 'not_tracked'] })
  reason: string;
}

export class StockTransferResponseDto {
  @ApiProperty({ type: StockTransferDto }) transfer: StockTransferDto;
  @ApiPropertyOptional() idempotentReplay?: boolean;
  /**
   * CQ-24, create only: lines the destination has no stock item for yet.
   * Dispatch refuses them unless the sender confirms `createAtDestination`.
   */
  @ApiPropertyOptional({ type: [TransferUnreadyLineDto] })
  unplaceable?: TransferUnreadyLineDto[];
}

export class StockTransferListResponseDto {
  @ApiProperty({ type: [StockTransferDto] }) transfers: StockTransferDto[];
  @ApiProperty() total: number;
}

export class TransferPartnerDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
  /** RX-11: a challan (same GSTIN) or a tax invoice (another GSTIN). */
  @ApiProperty({ enum: ['challan', 'invoice'] }) document: string;
}

/** CQ-24: an outlet of the business that can't move stock with this one yet. */
export class TransferBlockedPartnerDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
  @ApiProperty({ enum: TRANSFER_PARTNER_BLOCKS }) reason: string;
  /** The fix is at this outlet (its GSTIN); else at the other one. */
  @ApiProperty() fixHere: boolean;
}

export class TransferPartnersResponseDto {
  @ApiProperty({ type: [TransferPartnerDto] }) partners: TransferPartnerDto[];
  @ApiProperty({ type: [TransferBlockedPartnerDto] })
  blocked: TransferBlockedPartnerDto[];
}

// ── Stock elsewhere (RX-10) ───────────────────────────────────────────

/**
 * What to look up at the other outlets: a catalog product (and variant), or
 * one of this outlet's stock items. Exactly one of `catalogItemId` /
 * `inventoryItemId` (the service refuses both or neither).
 */
export class StockElsewhereQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  catalogItemId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  variantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  inventoryItemId?: string;
}

export class StockElsewhereOutletDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
  /**
   * On hand there in base units (3 dp); null when that outlet has no stock
   * item for it (not linked, no item with the same SKU) or doesn't track it.
   */
  @ApiProperty({ nullable: true, type: String }) onHand: string | null;
  @ApiProperty({ nullable: true, enum: ['g', 'ml', 'pc'], type: String })
  baseUnit: string | null;
  /** Stock can move between the two (a challan, or RX-11 a transfer invoice). */
  @ApiProperty() transferable: boolean;
  /** RX-11: on another GSTIN, so a transfer goes on a tax invoice. */
  @ApiProperty() byInvoice: boolean;
}

/**
 * Quantities only: no cost, no value. Only the server-chosen siblings of the
 * same entity on coverage; one on another GSTIN is transferable on a tax
 * invoice (`byInvoice`), one unregistered beside a registered one is listed
 * with `transferable: false`.
 */
export class StockElsewhereResponseDto {
  /** "Linen kurta · M", or the stock item's name. */
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) sku: string | null;
  @ApiProperty({ type: [StockElsewhereOutletDto] })
  outlets: StockElsewhereOutletDto[];
}

/** RX-11: the inward register of transfer invoices received (CA's ITC list). */
export class TransferRegisterQueryDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to: string;
}

export class TransferInwardRowDto {
  @ApiProperty() transferId: string;
  @ApiProperty() invoiceNumber: string;
  @ApiProperty() invoiceDate: string;
  @ApiProperty() supplierName: string;
  @ApiProperty() supplierGstin: string;
  @ApiProperty({ enum: ['intra', 'inter'] }) supplyType: string;
  @ApiProperty() taxableValue: string;
  @ApiProperty() cgst: string;
  @ApiProperty() sgst: string;
  @ApiProperty() igst: string;
  @ApiProperty() total: string;
  @ApiProperty({ nullable: true, type: String }) creditNoteNumber:
    string | null;
  @ApiProperty({ nullable: true, type: String }) creditNoteTotal: string | null;
  @ApiProperty() itcCgst: string;
  @ApiProperty() itcSgst: string;
  @ApiProperty() itcIgst: string;
  @ApiProperty({ nullable: true, type: String }) itcBookedAt: string | null;
}

export class TransferInwardRegisterResponseDto {
  @ApiProperty({ type: [TransferInwardRowDto] }) rows: TransferInwardRowDto[];
}
