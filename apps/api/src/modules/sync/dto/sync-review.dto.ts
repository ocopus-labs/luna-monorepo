import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { OFFLINE_FLAGS, type OfflineFlag } from '@ocopus/domain';

/**
 * Orders › Offline review (OFF-04, offline-write-brief §4.8, §12.4,
 * BE-OFF-09): the orders the offline sync flagged, for a manager to
 * acknowledge. MANAGER+ only (the rows carry totals).
 */
export class SyncReviewQueryDto {
  @ApiPropertyOptional({
    enum: ['open', 'resolved'],
    description:
      '`open` (default): a flag nobody acknowledged yet. `resolved`: every flag acknowledged.',
  })
  @IsOptional()
  @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';

  @ApiPropertyOptional({
    description: 'How many days back (by order creation), 1–30. Default 30.',
    minimum: 1,
    maximum: 30,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  days?: number;
}

export class ResolveSyncReviewDto {
  @ApiProperty({
    enum: OFFLINE_FLAGS,
    isArray: true,
    description:
      'The flags the manager looked at. Only flags the order carries count; a flag a later command adds re-opens the order.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(OFFLINE_FLAGS.length)
  @IsIn(OFFLINE_FLAGS, { each: true })
  flags: OfflineFlag[];
}

export class SyncReviewDetailDto {
  @ApiProperty({
    description: 'Command kind (`order.create`, `payment.record`, …).',
  })
  kind: string;
  @ApiProperty({ description: 'Device capture time, ISO.' })
  capturedAt: string;
  @ApiProperty({ enum: OFFLINE_FLAGS, isArray: true })
  flags: OfflineFlag[];
  @ApiPropertyOptional({
    description:
      'What the server did, in figures (`deviceTotal`/`serverTotal` for a re-price, `excess` for cash over the bill). Numbers only.',
    type: 'object',
    additionalProperties: { type: 'number' },
  })
  figures?: Record<string, number>;
}

export class SyncReviewItemDto {
  @ApiProperty() orderId: string;
  @ApiProperty() orderNumber: string;
  @ApiPropertyOptional({ nullable: true, type: Number })
  dailyNumber: number | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '`A1-0042`',
  })
  offlineRef: string | null;
  @ApiPropertyOptional({ nullable: true, type: String, description: '`A12`' })
  callLabel: string | null;
  @ApiProperty() status: string;
  @ApiProperty() paymentStatus: string;
  @ApiProperty({ description: "The server's order total (major units)." })
  total: number;
  @ApiProperty() balanceDue: number;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Supply time on the device, ISO.',
  })
  capturedAt: string | null;
  @ApiProperty({ description: 'Order creation on the server, ISO.' })
  createdAt: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  deviceId: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  deviceName: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Who captured the order (display name).',
  })
  actorName: string | null;
  @ApiProperty({
    enum: OFFLINE_FLAGS,
    isArray: true,
    description: 'Flags not yet acknowledged (empty when resolved).',
  })
  openFlags: OfflineFlag[];
  @ApiProperty({ enum: OFFLINE_FLAGS, isArray: true })
  flags: OfflineFlag[];
  @ApiPropertyOptional({ nullable: true, type: String })
  reviewedAt: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  reviewedByName: string | null;
  @ApiProperty({ type: [SyncReviewDetailDto] })
  details: SyncReviewDetailDto[];
}

export class SyncReviewDeviceDto {
  @ApiProperty() deviceId: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  lastSeenAt: string | null;
  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: 'Last command the server verified.',
  })
  lastSeq: number | null;
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'When a gap or an edited command was first seen on this device, ISO.',
  })
  chainBrokenAt: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  lastSyncAt: string | null;
}

export class SyncStuckCommandDto {
  @ApiProperty() commandId: string;
  @ApiProperty() deviceId: string;
  @ApiPropertyOptional({ nullable: true, type: String })
  deviceName: string | null;
  @ApiProperty() kind: string;
  @ApiProperty() attempts: number;
  @ApiProperty() lastAt: string;
}

export class SyncReviewListResponseDto {
  @ApiProperty({ type: [SyncReviewItemDto] })
  items: SyncReviewItemDto[];
  @ApiProperty({
    description: 'Open items in the window (all of them, not just this page).',
  })
  open: number;
  @ApiProperty({ type: [SyncReviewDeviceDto] })
  devices: SyncReviewDeviceDto[];
  @ApiProperty({ type: [SyncStuckCommandDto] })
  stuck: SyncStuckCommandDto[];
}

export class ResolveSyncReviewResponseDto {
  @ApiProperty() orderId: string;
  @ApiProperty({ enum: OFFLINE_FLAGS, isArray: true })
  reviewedFlags: OfflineFlag[];
  @ApiProperty({ enum: OFFLINE_FLAGS, isArray: true })
  openFlags: OfflineFlag[];
  @ApiProperty() reviewedAt: string;
}
