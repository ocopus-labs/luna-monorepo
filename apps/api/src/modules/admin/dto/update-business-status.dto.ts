import { IsString, IsIn, IsOptional, MaxLength } from 'class-validator';
import { BUSINESS_STATUSES } from '@ocopus/domain';

export class UpdateBusinessStatusDto {
  @IsString()
  @IsIn(BUSINESS_STATUSES)
  status: string;

  /** Why: goes on the platform audit. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
