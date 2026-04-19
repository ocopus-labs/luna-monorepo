import {
  IsString,
  IsOptional,
  IsArray,
  IsNumber,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateStationDto {
  @IsString()
  @MaxLength(50)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(7)
  displayColor?: string;

  @IsArray()
  @IsString({ each: true })
  categoryIds: string[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  sortOrder?: number;
}
