import {
  IsString,
  IsOptional,
  IsInt,
  IsObject,
  IsEnum,
  IsBoolean,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  TABLE_SHAPES,
  TableShape,
  TableStatus,
  TABLE_STATUSES,
} from '../interfaces';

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
  minPartySize?: number;

  @IsInt()
  @IsOptional()
  @Min(1)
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
  notes?: string;
}

export class UpdateTableDto {
  @IsString()
  @IsOptional()
  tableNumber?: string;

  @IsString()
  @IsOptional()
  displayName?: string;

  @IsInt()
  @Min(1)
  @Max(20)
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

  @IsEnum(Object.values(TABLE_STATUSES))
  @IsOptional()
  status?: TableStatus;

  @IsObject()
  @ValidateNested()
  @Type(() => UpdateTableSettingsDto)
  @IsOptional()
  settings?: UpdateTableSettingsDto;
}
