import {
  IsString,
  IsNotEmpty,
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
import { TABLE_SHAPES, TableShape } from '../interfaces';

export class TablePositionDto {
  @IsInt()
  @Min(0)
  x: number;

  @IsInt()
  @Min(0)
  y: number;

  @IsString()
  @IsOptional()
  floor?: string;

  @IsString()
  @IsOptional()
  section?: string;
}

export class TableDimensionsDto {
  @IsInt()
  @Min(1)
  width: number;

  @IsInt()
  @Min(1)
  height: number;
}

export class TableSettingsDto {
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

export class CreateTableDto {
  @IsString()
  @IsNotEmpty()
  tableNumber: string;

  @IsString()
  @IsNotEmpty()
  displayName: string;

  @IsInt()
  @Min(1)
  @Max(20)
  capacity: number;

  @IsObject()
  @ValidateNested()
  @Type(() => TablePositionDto)
  position: TablePositionDto;

  @IsEnum(TABLE_SHAPES)
  @IsOptional()
  shape?: TableShape;

  @IsObject()
  @ValidateNested()
  @Type(() => TableDimensionsDto)
  @IsOptional()
  dimensions?: TableDimensionsDto;

  @IsObject()
  @ValidateNested()
  @Type(() => TableSettingsDto)
  @IsOptional()
  settings?: TableSettingsDto;
}
