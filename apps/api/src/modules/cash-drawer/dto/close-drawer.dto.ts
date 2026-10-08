import {
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CloseDrawerDto {
  /** Cash counted in the drawer, in major units, at most 2 decimal places. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999.99)
  actualAmount: number;

  /**
   * Count per denomination key from `@ocopus/domain` `DENOMINATION_SETS`
   * (`{"note_500": 4, "coin_2": 3}`). Whole counts ≥ 0; the face values must
   * add up to `actualAmount`, else 400 `DRAWER_COUNT_MISMATCH` (BE-FIN-23).
   */
  @IsOptional()
  @IsObject()
  denominations?: Record<string, number>;

  /**
   * Required when the difference is at least the variance threshold
   * (finance-brief D6), else 400 `DRAWER_NOTE_REQUIRED`.
   */
  @IsOptional()
  @IsString()
  @MaxLength(500) // DRAWER_NOTE_MAX_LENGTH (a literal so the OpenAPI plugin documents it)
  notes?: string;

  /**
   * The session the client counted. When it is no longer the open one
   * (someone closed it, maybe opened another), the close is refused with 409
   * `DRAWER_NOT_OPEN` instead of closing a session nobody counted.
   */
  @IsOptional()
  @IsUUID()
  sessionId?: string;
}
