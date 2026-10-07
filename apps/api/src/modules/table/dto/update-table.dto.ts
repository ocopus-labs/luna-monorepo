import {
  IsString,
  IsOptional,
  IsInt,
  IsObject,
  IsEnum,
  IsBoolean,
  Min,
  Max,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { TABLE_SHAPES, TableShape } from '../interfaces';

export class UpdateTablePositionDto {
  @IsInt()
  @Min(0)
  @IsOptional()
  x?: number;

  @IsInt()
  @Min(0)
  @IsOptional()
  y?: number;

  @IsString()
  @IsOptional()
  floor?: string;

  @IsString()
  @IsOptional()
  section?: string;
}

export class UpdateTableDimensionsDto {
  @IsInt()
  @Min(1)
  @IsOptional()
  width?: number;

  @IsInt()
  @Min(1)
  @IsOptional()
  height?: number;
}

export class UpdateTableSettingsDto {
  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(50)
  minPartySize?: number;

  @IsInt()
  @IsOptional()
  @Min(1)
  @Max(50)
  maxPartySize?: number;

  @IsBoolean()
  @IsOptional()
  isReservable?: boolean;

  @IsInt()
  @IsOptional()
  @Min(15)
  defaultTurnoverTime?: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

export class UpdateTableDto {
  @IsString()
  @IsOptional()
  tableNumber?: string;

  @IsString()
  @IsOptional()
  displayName?: string;

  /** Seats (1–50, Q56). */
  @IsInt()
  @Min(1)
  @Max(50)
  @IsOptional()
  capacity?: number;

  @IsObject()
  @ValidateNested()
  @Type(() => UpdateTablePositionDto)
  @IsOptional()
  position?: UpdateTablePositionDto;

  @IsEnum(TABLE_SHAPES)
  @IsOptional()
  shape?: TableShape;

  @IsObject()
  @ValidateNested()
  @Type(() => UpdateTableDimensionsDto)
  @IsOptional()
  dimensions?: UpdateTableDimensionsDto;

  @IsObject()
  @ValidateNested()
  @Type(() => UpdateTableSettingsDto)
  @IsOptional()
  settings?: UpdateTableSettingsDto;
}
