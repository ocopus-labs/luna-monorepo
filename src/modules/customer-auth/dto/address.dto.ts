import { PartialType } from '@nestjs/mapped-types';
import {
  IsString,
  IsOptional,
  IsBoolean,
  IsNumber,
  MaxLength,
  Matches,
  Min,
  Max,
} from 'class-validator';
// Imported from the file, not the `src/lib/common` barrel: that barrel
// re-exports @thallesp/nestjs-better-auth, which is ESM-only and fails to parse
// under Jest's CJS runtime (same constraint as the APIError import in
// customer-auth.config.ts). A DTO is loaded by controller specs, so pulling the
// barrel in here breaks suites that never touch Better Auth.
import { IsPhoneNumber } from 'src/lib/common/decorators/is-phone-number.decorator';

export class CreateAddressDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  contactName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  @IsPhoneNumber()
  contactPhone?: string;

  @IsString()
  @MaxLength(200)
  line1: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  line2?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  landmark?: string;

  @IsString()
  @MaxLength(100)
  city: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  @IsString()
  @MaxLength(12)
  @Matches(/^[\d\s-]+$/, { message: 'Invalid pincode' })
  pincode: string;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateAddressDto extends PartialType(CreateAddressDto) {}
