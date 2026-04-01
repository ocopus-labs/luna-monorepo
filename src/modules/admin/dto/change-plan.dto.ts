import { IsString, IsOptional, MaxLength } from 'class-validator';

export class ChangePlanDto {
  @IsString()
  planId: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
