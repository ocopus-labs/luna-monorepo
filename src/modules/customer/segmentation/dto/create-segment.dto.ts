import {
  IsString,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsBoolean,
  MaxLength,
} from 'class-validator';

export class SegmentRulesDto {
  @IsOptional()
  minOrders?: number;

  @IsOptional()
  minSpend?: number;

  @IsOptional()
  lastVisitDays?: number;

  @IsOptional()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  status?: string;
}

export class CreateSegmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @IsObject()
  @IsNotEmpty()
  rules: SegmentRulesDto;

  @IsOptional()
  @IsBoolean()
  autoRefresh?: boolean;
}

export class PreviewSegmentDto {
  @IsObject()
  @IsNotEmpty()
  rules: SegmentRulesDto;
}
