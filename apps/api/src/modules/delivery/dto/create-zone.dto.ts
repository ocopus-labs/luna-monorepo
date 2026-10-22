import { Transform, Type } from 'class-transformer';
import {
  IsString,
  IsNotEmpty,
  IsInt,
  IsArray,
  Matches,
  Max,
  MaxLength,
  Min,
  ArrayMaxSize,
  ArrayMinSize,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { DELIVERY_LIMITS } from '@ocopus/domain';

/** A number or decimal string as the decimal string it stands for (BE-DLV-06). */
export const toMoneyString = ({ value }: { value: unknown }) =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : value;

const MONEY_MESSAGE =
  'must be an amount with at most 2 decimals, like "40" or "40.50"';

/**
 * A delivery zone (BE-DLV-04/06): a `[lat, lng][]` outline of 3–200 points
 * (checked for range and self-intersection by the service with the shared
 * geometry module), money as decimal strings with ≤ 2 dp (numbers are
 * accepted and read as their decimal string).
 */
export class CreateZoneDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(DELIVERY_LIMITS.nameMax)
  name: string;

  @IsArray()
  @ArrayMinSize(DELIVERY_LIMITS.zoneVerticesMin)
  @ArrayMaxSize(DELIVERY_LIMITS.zoneVerticesMax + 1)
  polygon: [number, number][];

  @Transform(toMoneyString)
  @Matches(DELIVERY_LIMITS.moneyPattern, {
    message: `deliveryFee ${MONEY_MESSAGE}`,
  })
  deliveryFee: string;

  @Transform(toMoneyString)
  @Matches(DELIVERY_LIMITS.moneyPattern, {
    message: `minOrderAmount ${MONEY_MESSAGE}`,
  })
  minOrderAmount: string;

  @IsInt()
  @Min(1)
  @Max(DELIVERY_LIMITS.estimatedMinutesMax)
  estimatedMinutes: number;
}

/** One distance band: "up to `maxKm` km: fee, minimum order, +minutes". */
export class DeliveryBandInputDto {
  /** Keep the id of a band being edited; omit for a new one. */
  @IsOptional()
  @IsUUID()
  id?: string;

  @Type(() => Number)
  @Min(0.01)
  @Max(50)
  maxKm: number;

  @Transform(toMoneyString)
  @Matches(DELIVERY_LIMITS.moneyPattern, { message: `fee ${MONEY_MESSAGE}` })
  fee: string;

  @Transform(toMoneyString)
  @Matches(DELIVERY_LIMITS.moneyPattern, {
    message: `minOrder ${MONEY_MESSAGE}`,
  })
  minOrder: string;

  @IsInt()
  @Min(0)
  @Max(DELIVERY_LIMITS.estimatedMinutesMax)
  extraMinutes: number;
}

/** `PUT …/delivery/bands`: the whole list, nearest first (≤ 6). */
export class ReplaceDeliveryBandsDto {
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => DeliveryBandInputDto)
  bands: DeliveryBandInputDto[];
}
