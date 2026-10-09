import { OmitType, PartialType } from '@nestjs/swagger';
import { IsOptional, IsString, IsIn } from 'class-validator';
import { CUSTOMER_EDITABLE_STATUSES } from '@ocopus/domain';
import { CreateCustomerDto } from './create-customer.dto';

export class UpdateCustomerDto extends PartialType(
  OmitType(CreateCustomerDto, ['marketingConsent'] as const),
) {
  @IsOptional()
  @IsString()
  @IsIn([...CUSTOMER_EDITABLE_STATUSES])
  status?: string;
}
