import {
  STOREFRONT_TAKEDOWN_REASONS,
  type StorefrontTakedownReason,
} from '@ocopus/domain';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/** `POST /admin/businesses/:id/storefront/reset` (GC4 takedown). */
export class AdminResetStorefrontDto {
  /** Why: goes on the platform audit row. */
  @IsIn(STOREFRONT_TAKEDOWN_REASONS)
  reasonCode: StorefrontTakedownReason;

  /** A note for the audit (ticket, complaint reference). Needed for `other`. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @ValidateIf(
    (o: AdminResetStorefrontDto) => o.reasonCode === 'other' || !!o.note,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note?: string;
}

export class AdminResetStorefrontResponseDto {
  /** The `settings.storefront` keys the reset changed (empty: nothing to clear). */
  clearedKeys: string[];
  /** The `storefront` section version after the reset. */
  version: number;
}
