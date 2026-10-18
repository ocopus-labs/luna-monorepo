import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class EraseCustomerDto {
  /** The customer's name typed exactly (422 `ERASE_CONFIRMATION_MISMATCH`). */
  @IsString()
  @MaxLength(255)
  confirmName: string;

  /** The open privacy request this erase answers (compliance PR-4); closed by it. */
  @IsOptional()
  @IsUUID()
  requestId?: string;
}

export class CustomerDataExportQueryDto {
  /** The open privacy request this export answers (compliance PR-4); closed by it. */
  @IsOptional()
  @IsUUID()
  requestId?: string;
}
