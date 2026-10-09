import {
  IsString,
  IsOptional,
  IsEmail,
  IsArray,
  IsObject,
  IsNotEmpty,
  IsBoolean,
  MaxLength,
  Matches,
  ArrayMaxSize,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** GSTIN: 2-digit state, 10-char PAN, entity, `Z`, checksum (15 chars). */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export class CustomerAddressDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  street?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  /** Indian PIN code (6 digits) at launch. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'postalCode must be a 6-digit PIN code' })
  postalCode?: string;
}

export class CreateCustomerDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  /**
   * Any common form of a mobile number (`9876543210`, `+91 98765 43210`). The
   * server normalises to E.164 and refuses anything else with 400
   * `CUSTOMER_PHONE_INVALID`.
   */
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  phone: string;

  @Transform(trim)
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CustomerAddressDto)
  address?: CustomerAddressDto;

  /** Don't record health or payment details here. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsOptional()
  @Matches(GSTIN_PATTERN, { message: 'taxId must be a 15-character GSTIN' })
  taxId?: string;

  /**
   * Managers only: the customer agreed to receive marketing emails, with the
   * notice shown (an unticked box they ticked). Recorded as an `email`
   * consent from `staff_in_person`. Ignored (and audited) for STAFF.
   */
  @IsOptional()
  @IsBoolean()
  marketingConsent?: boolean;
}
