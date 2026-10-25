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
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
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
}

export class DispatchTransferDto extends TransferActionDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(STOCK_TRANSFER_MAX_LINES)
  @ValidateNested({ each: true })
  @Type(() => DispatchTransferLineDto)
  lines?: DispatchTransferLineDto[];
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
}

export class TransferReceiptDto {
  @ApiProperty() id: string;
  @ApiProperty() receivedAt: string;
  @ApiProperty({ nullable: true, type: String }) receivedByName: string | null;
  @ApiProperty() closes: boolean;
  @ApiProperty({ nullable: true, type: String }) value: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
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
  @ApiProperty() lineCount: number;
  @ApiProperty({ type: [TransferLineDto] }) lines: TransferLineDto[];
  @ApiProperty({ type: [TransferReceiptDto] }) receipts: TransferReceiptDto[];
}

export class StockTransferResponseDto {
  @ApiProperty({ type: StockTransferDto }) transfer: StockTransferDto;
  @ApiPropertyOptional() idempotentReplay?: boolean;
}

export class StockTransferListResponseDto {
  @ApiProperty({ type: [StockTransferDto] }) transfers: StockTransferDto[];
  @ApiProperty() total: number;
}

export class TransferPartnerDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] }) kind: string;
}

export class TransferPartnersResponseDto {
  @ApiProperty({ type: [TransferPartnerDto] }) partners: TransferPartnerDto[];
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
  /** Stock can move between the two by delivery challan (same GSTIN). */
  @ApiProperty() transferable: boolean;
}

/**
 * Quantities only: no cost, no value. Only the server-chosen siblings of the
 * same entity on coverage; one on another GSTIN is listed with
 * `transferable: false`.
 */
export class StockElsewhereResponseDto {
  /** "Linen kurta · M", or the stock item's name. */
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) sku: string | null;
  @ApiProperty({ type: [StockElsewhereOutletDto] })
  outlets: StockElsewhereOutletDto[];
}
