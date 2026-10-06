import { IsString, IsIn } from 'class-validator';
import { BUSINESS_STATUSES } from '@ocopus/domain';

export class UpdateBusinessStatusDto {
  @IsString()
  @IsIn(BUSINESS_STATUSES)
  status: string;
}
