import { IsString, MaxLength } from 'class-validator';

export class EraseCustomerDto {
  /** The customer's name typed exactly (422 `ERASE_CONFIRMATION_MISMATCH`). */
  @IsString()
  @MaxLength(255)
  confirmName: string;
}
