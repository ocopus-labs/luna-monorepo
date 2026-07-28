import {
  IsString,
  IsOptional,
  IsObject,
  IsUrl,
  IsArray,
  ValidateIf,
} from 'class-validator';
import { IsTimeZone } from 'src/lib/common/decorators/is-time-zone.decorator';

export class UpdateBusinessSettingsDto {
  @IsString()
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @IsString()
  @IsOptional()
  currency?: string;

  @IsString()
  @IsOptional()
  taxRate?: string;

  @IsObject()
  @IsOptional()
  businessHours?: Record<
    string,
    { open: string; close: string; isClosed?: boolean }
  >;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  paymentMethods?: string[];

  // NOTE: no `features` here on purpose. It used to be declared as
  // `@IsObject() features?: string[]` -- a decorator/type mismatch that
  // rejected the array it claimed to accept, and `updateSettings()` spreads
  // the DTO into the settings JSON, so it would have landed in
  // `settings.features` rather than the `enabledFeatures` column. Feature
  // toggles have dedicated endpoints: POST /business/:id/features/enable|disable.
}

export class UpdateBusinessLogoDto {
  // An empty string is an explicit "remove the logo" -- the only way to clear
  // one. Anything non-empty must be either a `data:` upload or a real URL.
  @IsString()
  @ValidateIf(
    (o: UpdateBusinessLogoDto) => !!o.logo && !o.logo.startsWith('data:'),
  )
  @IsUrl({}, { message: 'logo must be a valid URL' })
  logo: string;
}
