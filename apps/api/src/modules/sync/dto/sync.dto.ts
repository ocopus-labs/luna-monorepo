import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CARD_APPROVAL_CODE_PATTERN,
  CARD_LAST4_PATTERN,
  OFFLINE_AUDIT_EVENTS,
  OFFLINE_FLAGS,
  OFFLINE_OUTCOMES,
  OFFLINE_SYNC_LIMITS,
  UPI_REFERENCE_PATTERN,
  type OfflineAuditEvent,
  type OfflineFlag,
  type OfflineOutcome,
} from '@ocopus/domain';
import {
  CancelItemDto,
  CreateOrderDto,
  OrderItemDto,
} from 'src/modules/order/dto';

/**
 * `POST /business/:businessId/sync/commands` (OFF-03a, offline-write-brief
 * §3.6). The commands are read raw (their signatures cover their exact
 * bytes), so this DTO only bounds the list; each command's envelope and
 * payload are checked per command and answered per command.
 */
export class SyncCommandsDto {
  @ApiProperty({
    description:
      'Signed offline commands (`OfflineCommand` in @ocopus/domain), in device `seq` order. 1–50 per batch, at most 1 MB.',
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(OFFLINE_SYNC_LIMITS.maxCommands)
  @IsObject({ each: true })
  commands: Record<string, unknown>[];

  @ApiPropertyOptional({
    description:
      'LAN-01 (offline-write-brief §10.4): the relaying hub’s device id, sent by the designated outlet hub forwarding its tills’ commands. Each command keeps its own capture signature and is checked against its own (shared, active) device; the uploader must be this hub. Absent when a device sends its own commands.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  via?: string;
}

export class SyncCommandRefsDto {
  @ApiPropertyOptional() orderId?: string;
  @ApiPropertyOptional() orderNumber?: string;
  @ApiPropertyOptional() dailyNumber?: number;
  @ApiPropertyOptional() paymentId?: string;
  @ApiPropertyOptional() invoiceNumber?: string;
}

export class SyncCommandServerDto {
  @ApiProperty() total: number;
  @ApiProperty() balanceDue: number;
  @ApiProperty() paymentStatus: string;
  @ApiProperty() status: string;
}

export class SyncCommandResultDto {
  @ApiProperty() id: string;

  @ApiProperty({ enum: OFFLINE_OUTCOMES })
  outcome: OfflineOutcome;

  @ApiPropertyOptional({ description: 'From ERROR_CODES.' })
  code?: string;

  @ApiPropertyOptional() message?: string;

  @ApiPropertyOptional({ type: SyncCommandRefsDto })
  refs?: SyncCommandRefsDto;

  @ApiPropertyOptional({ type: SyncCommandServerDto })
  server?: SyncCommandServerDto;

  @ApiPropertyOptional({ enum: OFFLINE_FLAGS, isArray: true })
  flags?: OfflineFlag[];

  @ApiPropertyOptional({
    description:
      'Retry only: server failures so far. `stuck` after 3 while other commands succeed (§3.7).',
  })
  attempts?: number;

  @ApiPropertyOptional() stuck?: boolean;
}

export class SyncReceiptDto {
  @ApiProperty({ description: 'The offline grant key id that signed it.' })
  kid: string;
  @ApiProperty({ description: 'base64url Ed25519 signature.' })
  sig: string;
}

export class SyncCommandsResponseDto {
  @ApiProperty({ type: [SyncCommandResultDto] })
  results: SyncCommandResultDto[];

  @ApiProperty({
    description:
      'The change-feed cursor after this batch (`GET …/pos/changes?since=`), so the device’s own writes don’t echo as refetches.',
  })
  cursor: string;

  @ApiPropertyOptional({
    type: SyncReceiptDto,
    description:
      'LAN-01: on a batch relayed by the outlet hub (`via`), the cloud’s Ed25519 signature (the offline grant key) over this business, the hub and `results` (`syncReceiptSigningInput` in @ocopus/domain). The till accepts the hub’s answer only when it verifies; otherwise it sends the batch directly. Absent when sent directly or when no grant key is configured.',
  })
  receipt?: SyncReceiptDto;
}

// ── Payloads, validated per command kind ─────────────────────────────────

/** `order.create`: the till route's body (customers, coupons, points and app orders are online only). */
export class SyncCreateOrderPayloadDto extends CreateOrderDto {}

export class SyncAddItemsPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];
}

export class SyncKotPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsOptional()
  @IsBoolean()
  reprint?: boolean;

  @IsOptional()
  @IsISO8601()
  printedAt?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  lineIds?: string[];
}

export class SyncVoidItemPayloadDto extends CancelItemDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsString()
  @MaxLength(64)
  itemId: string;
}

export class SyncDiscountPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsIn(['percentage', 'fixed'])
  type: 'percentage' | 'fixed';

  @IsNumber()
  @Min(0)
  value: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;
}

export const SYNC_ORDER_STATUSES = [
  'preparing',
  'ready',
  'serving',
  'completed',
  'cancelled',
] as const;

export class SyncOrderStatusPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsIn(SYNC_ORDER_STATUSES)
  status: (typeof SYNC_ORDER_STATUSES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  /**
   * QA P0-1: close an order with money still due, on purpose. Needs a
   * manager (the actor, or the command's device-PIN approver); without it a
   * close of an unpaid order means "kitchen done" (see `UpdateOrderStatusDto`).
   */
  @IsOptional()
  @IsBoolean()
  closeUnpaid?: boolean;
}

export const SYNC_ITEM_STATUSES = ['preparing', 'ready', 'served'] as const;

export class SyncItemStatusPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  itemIds: string[];

  @IsIn(SYNC_ITEM_STATUSES)
  status: (typeof SYNC_ITEM_STATUSES)[number];
}

export class SyncPaymentPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(10_000_000)
  amount: number;

  @IsString()
  @MaxLength(32)
  method: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  cashReceived?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1_000_000)
  tipAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  transactionReference?: string;

  /** OFF-06: an offline card payment's last 4 digits (never more card data). */
  @IsOptional()
  @IsString()
  @Matches(CARD_LAST4_PATTERN)
  cardLast4?: string;

  /** OFF-06: the approval code on the terminal slip. */
  @IsOptional()
  @IsString()
  @Matches(CARD_APPROVAL_CODE_PATTERN)
  approvalCode?: string;

  /** OFF-06: a UPI payment's 12-digit UTR or its last 4, when typed. */
  @IsOptional()
  @IsString()
  @Matches(UPI_REFERENCE_PATTERN)
  upiReference?: string;
}

export class SyncAuditPayloadDto {
  @IsIn(OFFLINE_AUDIT_EVENTS)
  event: OfflineAuditEvent;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  reason?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  count?: number;
}

/**
 * LAN-02 `order.transfer`: move an open order to another table. Offline only
 * while the outlet hub was authority (`payload.offline.hub`, §10.4); the
 * server re-checks the table at replay. `targetTableNumber` is what the till
 * showed (display only: the server uses its own table row).
 */
export class SyncTransferPayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsString()
  @MaxLength(64)
  targetTableId: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  targetTableNumber?: string;
}

/**
 * LAN-02 `order.merge`: fold `sourceOrderId` into `orderId` (the target).
 * Offline only under the hub; MANAGER+ as online; the source must be unpaid.
 */
export class SyncMergePayloadDto {
  @IsString()
  @MaxLength(64)
  orderId: string;

  @IsString()
  @MaxLength(64)
  sourceOrderId: string;
}
