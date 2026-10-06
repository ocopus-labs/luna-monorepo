import { IsString, IsOptional, MaxLength } from 'class-validator';
import { ApiSchema } from '@nestjs/swagger';

// Distinct schema name: subscription/dto/change-plan.dto.ts has its own
// ChangePlanDto, and OpenAPI keys schemas by name.
@ApiSchema({ name: 'AdminChangePlanDto' })
export class ChangePlanDto {
  @IsString()
  planId: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
