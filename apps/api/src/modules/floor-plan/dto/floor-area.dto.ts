import { PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { FLOOR_LIMITS } from '@ocopus/domain';

/**
 * `POST …/floor-areas`. A room or floor on the plan. Canvas size is in layout
 * units (default 1200 × 800). The background is an image uploaded with
 * `POST /uploads/images` (`purpose: floor_plan`), drawn under the plan so the
 * owner can trace the real room.
 */
export class CreateFloorAreaDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(FLOOR_LIMITS.areaNameMax)
  name: string;

  /** Tab order; default the end of the list. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  sortOrder?: number;

  @IsOptional()
  @IsInt()
  @Min(FLOOR_LIMITS.canvasWidthMin)
  @Max(FLOOR_LIMITS.canvasWidthMax)
  width?: number;

  @IsOptional()
  @IsInt()
  @Min(FLOOR_LIMITS.canvasHeightMin)
  @Max(FLOOR_LIMITS.canvasHeightMax)
  height?: number;

  @IsOptional()
  @IsInt()
  @Min(FLOOR_LIMITS.gridSizeMin)
  @Max(FLOOR_LIMITS.gridSizeMax)
  gridSize?: number;

  /** HTTPS URL from `POST /uploads/images`; null removes the background. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(FLOOR_LIMITS.backgroundUrlMax)
  backgroundImageUrl?: string | null;

  /** 0 (invisible) to 1. Default 0.5. */
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  backgroundOpacity?: number;

  /** Layout units per image pixel. Default 1. */
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(FLOOR_LIMITS.backgroundScaleMin)
  @Max(FLOOR_LIMITS.backgroundScaleMax)
  backgroundScale?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-FLOOR_LIMITS.backgroundOffsetMax)
  @Max(FLOOR_LIMITS.backgroundOffsetMax)
  backgroundOffsetX?: number;

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-FLOOR_LIMITS.backgroundOffsetMax)
  @Max(FLOOR_LIMITS.backgroundOffsetMax)
  backgroundOffsetY?: number;

  /** When true the editor must not let the background be dragged. Default true. */
  @IsOptional()
  @IsBoolean()
  backgroundLocked?: boolean;
}

/**
 * `PATCH …/floor-areas/:areaId`. Shrinking the canvas below a table or
 * fixture is a 400 `FLOOR_LAYOUT_INVALID` listing them. A width or height
 * change bumps `layoutVersion`.
 */
export class UpdateFloorAreaDto extends PartialType(CreateFloorAreaDto) {}
