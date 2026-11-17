import { ApiProperty } from '@nestjs/swagger';

/**
 * A table's current session on staff reads (`STAFF_TABLE_SESSION_FIELDS` in
 * `@ocopus/domain`). Never the session's QR PIN (staff read it from
 * `GET …/tables/:id/qr-pin`) or the device HMACs behind the PIN check.
 */
export class TableSessionResponseDto {
  orderId?: string;
  orderNumber?: string;
  startedAt?: string;
  /** `manual`, `order`, `reservation` or `waitlist`. */
  source?: string;
  staffId?: string | null;
  staffName?: string | null;
  customerCount?: number;
  partySize?: number;
  reservationId?: string;
  waitlistEntryId?: string;
  qrSeated?: boolean;
  /**
   * The table's running bill (QA P1-3): balance due summed over every
   * accepted open order on the table; null when the session's order can't
   * be resolved.
   */
  currentTotal?: number | null;
  /** Live lines over those orders. */
  itemCount?: number;
  /** Accepted open orders (bills) on the table. */
  openOrderCount?: number;
  /**
   * CQ-23 (PD-14): the party has paid: every open bill is settled, or the
   * bill the session names closed paid. The floor shows "Paid · Clear table";
   * the table is never freed by itself.
   */
  paid?: boolean;
}

/** The QR link on a table (MANAGER+ only). */
export class TableQrLinkDto {
  url: string;
  generatedAt?: string;
}

/**
 * A table on the staff table and floor routes (`toStaffTable` allow-list).
 * Never `qrToken`; `qrCode` only for MANAGER+ (`TABLE_QR_ROLES`).
 */
export class TableResponseDto {
  id: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  tableNumber: string;
  displayName: string;
  capacity: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  position: Record<string, unknown>;
  shape: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  dimensions: Record<string, unknown> | null;
  status: string;
  areaId: string | null;
  rotation: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  seatLayout: Record<string, unknown> | null;
  currentSession: TableSessionResponseDto | null;
  qrPausedAt: Date | null;
  callsMutedUntil: Date | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  settings: Record<string, unknown>;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  maintenanceLog: Record<string, unknown>[];
  createdAt: Date;
  updatedAt: Date;
  /** Today's active bookings (`GET …/tables` only). */
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    required: false,
  })
  reservations?: Record<string, unknown>[];
  /** MANAGER+ only. */
  qrCode?: TableQrLinkDto | null;
  /**
   * CQ-12: QR orders on this table waiting for staff to accept (`GET
   * …/tables` and the floor plan). A waiting order doesn't seat the table,
   * so a free table can have one. A count, no amounts.
   */
  @ApiProperty({ required: false, minimum: 0 })
  awaitingApproval?: number;
}

/** `GET …/tables`. */
export class TableListResponseDto {
  tables: TableResponseDto[];
}

/** `{ table }` from the single-table routes. */
export class TableEnvelopeDto {
  table: TableResponseDto;
}
