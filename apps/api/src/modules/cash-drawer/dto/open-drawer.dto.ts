import { IsNumber, Max, Min } from 'class-validator';

export class OpenDrawerDto {
  /** The counted float, in major units, at most 2 decimal places. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999.99)
  openingAmount: number;
}
