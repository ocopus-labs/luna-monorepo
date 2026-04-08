import {
  IsString,
  IsOptional,
  IsArray,
  IsBoolean,
  IsObject,
  IsDateString,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ReportFilterDto {
  @IsDateString()
  @IsOptional()
  startDate?: string;

  @IsDateString()
  @IsOptional()
  endDate?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsOptional()
  staffId?: string;

  @IsString()
  @IsOptional()
  paymentMethod?: string;

  @IsString()
  @IsOptional()
  orderStatus?: string;
}

export class ReportQueryDto {
  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  metrics: string[];

  @IsArray()
  @IsString({ each: true })
  @ArrayMinSize(1)
  dimensions: string[];

  @IsObject()
  @IsOptional()
  @ValidateNested()
  @Type(() => ReportFilterDto)
  filters?: ReportFilterDto;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  sortBy?: string[];
}

export class SaveReportDto {
  @IsString()
  name: string;

  @IsObject()
  @ValidateNested()
  @Type(() => ReportQueryDto)
  config: ReportQueryDto;

  @IsBoolean()
  @IsOptional()
  isShared?: boolean;
}
