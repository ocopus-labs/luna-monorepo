import { ApiProperty } from '@nestjs/swagger';
import { TAX_REGIMES } from '@ocopus/domain';
import type { TaxRegime } from '../interfaces';
import {
  GstConfigDto,
  SalesTaxConfigDto,
  VatConfigDto,
} from './update-tax-settings.dto';

/** `settings.tax` as read and saved (`GET/PUT …/tax/settings`). */
export class TaxSettingsViewDto {
  enabled: boolean;
  @ApiProperty({ enum: TAX_REGIMES })
  regime: TaxRegime;
  registrationNumber: string;
  legalName: string;
  regionCode: string;
  regionName: string;
  defaultTaxRate: number;
  invoicePrefix: string;
  /**
   * Month the financial year starts (1–12). When the business never chose
   * one: April (4) for an Indian business, January (1) elsewhere.
   */
  financialYearStart: number;
  gstConfig?: GstConfigDto;
  vatConfig?: VatConfigDto;
  salesTaxConfig?: SalesTaxConfigDto;
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class TaxSettingsResponseDto {
  settings: TaxSettingsViewDto;
}
