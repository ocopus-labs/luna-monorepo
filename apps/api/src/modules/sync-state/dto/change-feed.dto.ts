import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CHANGE_ENTITIES,
  CHANGE_FEED_PAGE_LIMIT,
  CHANGE_OPS,
  type ChangeEntity,
  type ChangeOp,
} from '@ocopus/domain';

export class ChangeFeedQueryDto {
  /**
   * Where to continue: the `cursor` of the previous page, or
   * `sync-state.changes.cursor` after a full refetch. Required; a missing or
   * malformed cursor is a 400 `CHANGES_CURSOR_INVALID`. Cursors are global
   * positions, not bound to a business: a device that switches business
   * must start again from that business's `sync-state.changes.cursor`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  since?: string;

  /** Rows per page, 1–500 (default 500). */
  @ApiPropertyOptional({
    minimum: 1,
    maximum: CHANGE_FEED_PAGE_LIMIT,
    default: CHANGE_FEED_PAGE_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CHANGE_FEED_PAGE_LIMIT)
  limit?: number;

  /**
   * LAN-01: `staff` projects every row as a STAFF member would see it,
   * whatever the caller's role. The outlet hub reads the feed this way, so
   * the replica it serves to every till on the LAN never carries more than
   * STAFF may see (it only ever narrows).
   */
  @ApiPropertyOptional({ enum: ['staff'] })
  @IsOptional()
  @IsIn(['staff'])
  view?: 'staff';
}

export class ChangeFeedEntryDto {
  @ApiProperty({ enum: CHANGE_ENTITIES })
  entity: ChangeEntity;
  /**
   * The order, table, floor area, menu record or member user id; for `stock`
   * `<menuItemId>:<optionId>` (option empty = the dish); for `settings` the
   * section (`*` = a save that moved no section version).
   */
  entityId: string;
  @ApiProperty({ enum: CHANGE_OPS })
  op: ChangeOp;
  /**
   * The newest version the log recorded for it (order/table/stock: updated
   * ms; floor: layoutVersion; menu: revision; settings: section version).
   */
  version: number;
  /**
   * `order`, `table`, `stock` upserts only: the current row, projected for a
   * device store (`toPersistedOrder` / `toPersistedTable` from
   * `@ocopus/domain`, stock as `GET …/inventory/stock-states` sends it). At
   * least as new as `version`. Other entities: refetch that family.
   */
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  data?: Record<string, unknown>;
}

/**
 * OFF-02a (offline-write-brief §5.4): one page of committed changes, at most
 * one entry per entity (the newest), in commit-safe order.
 */
export class ChangeFeedResponseDto {
  /** Pass as `since` for the next read. Opaque; ordered as a plain string. */
  cursor: string;
  /** True when more changes are waiting: read again at once. */
  more: boolean;
  @ApiProperty({ type: [ChangeFeedEntryDto] })
  changes: ChangeFeedEntryDto[];
}
