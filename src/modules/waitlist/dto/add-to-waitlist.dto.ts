import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  Max,
} from 'class-validator';

export class AddToWaitlistDto {
  @IsString()
  @IsNotEmpty()
  customerName: string;

  @IsString()
  @IsOptional()
  customerPhone?: string;

  @IsInt()
  @Min(1)
  @Max(50)
  partySize: number;

  @IsString()
  @IsOptional()
  notes?: string;
}
