import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  IsDateString,
  IsArray,
  ValidateNested,
  Matches,
  Min,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateShiftTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be in HH:mm format',
  })
  startTime: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime must be in HH:mm format',
  })
  endTime: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  breakMinutes?: number;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  color?: string;
}

export class CreateShiftDto {
  @IsString()
  @IsNotEmpty()
  businessUserId: string;

  @IsString()
  @IsOptional()
  templateId?: string;

  @IsDateString()
  @IsNotEmpty()
  date: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime must be in HH:mm format',
  })
  startTime: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime must be in HH:mm format',
  })
  endTime: string;

  @IsInt()
  @Min(0)
  @IsOptional()
  @Type(() => Number)
  breakMinutes?: number;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

export class BulkCreateShiftsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateShiftDto)
  shifts: CreateShiftDto[];
}

export class CreateLeaveRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  type: string;

  @IsDateString()
  @IsNotEmpty()
  startDate: string;

  @IsDateString()
  @IsNotEmpty()
  endDate: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  reason?: string;
}
