import { Type } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

const SIDES = ['survivor', 'duplicate'] as const;

/** Which record's value to keep, per contact field (default: survivor's, or the other's when empty). */
export class MergeFieldChoicesDto {
  @IsOptional() @IsIn([...SIDES]) name?: (typeof SIDES)[number];
  @IsOptional() @IsIn([...SIDES]) phone?: (typeof SIDES)[number];
  @IsOptional() @IsIn([...SIDES]) email?: (typeof SIDES)[number];
  @IsOptional() @IsIn([...SIDES]) address?: (typeof SIDES)[number];
  @IsOptional() @IsIn([...SIDES]) taxId?: (typeof SIDES)[number];
}

export class MergeCustomersDto {
  @IsUUID()
  survivorId: string;

  @IsUUID()
  duplicateId: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MergeFieldChoicesDto)
  fieldChoices?: MergeFieldChoicesDto;

  /** One key per merge attempt; a replay returns the first result. */
  @IsString()
  @MinLength(8)
  @MaxLength(100)
  idempotencyKey: string;
}

export class MergePreviewQueryDto {
  @IsUUID()
  survivorId: string;

  @IsUUID()
  duplicateId: string;
}
