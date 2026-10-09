import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsBoolean,
  Matches,
  MaxLength,
} from 'class-validator';

/**
 * Category colours are the chart tokens (`chart-1` … `chart-8`, see
 * `EXPENSE_CATEGORY_COLORS`), so a category reads in light and dark; older
 * rows may hold a `#rrggbb` hex, which stays accepted.
 */
export class CreateExpenseCategoryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  description?: string;

  @Matches(/^(chart-[1-8]|#[0-9a-fA-F]{6})$/, {
    message: 'color must be a chart token (chart-1 … chart-8) or #rrggbb',
  })
  color: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  icon?: string;
}

export class UpdateExpenseCategoryDto {
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(50)
  name?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @Matches(/^(chart-[1-8]|#[0-9a-fA-F]{6})$/, {
    message: 'color must be a chart token (chart-1 … chart-8) or #rrggbb',
  })
  color?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  icon?: string;

  /** Hide or show the category in pickers. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
