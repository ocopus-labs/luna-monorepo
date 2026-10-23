import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import {
  BUSINESS_PALETTES,
  POS_DEFAULT_ORDER_TYPES,
  type BusinessPalette,
  type PosDefaultOrderType,
} from '@ocopus/domain';

/**
 * Brand-level defaults a franchise may store (franchise-plan §7 Q9): an
 * allowlist only. Never tax, GSTIN, invoice series, currency, timezone,
 * gateway keys or hours: those are each outlet's own and stay out of reach of
 * HQ. Until the central-menu PR (F7) nothing pushes these to outlets; this
 * DTO only stops unvalidated JSON being stored on the franchise meanwhile.
 *
 * The service keeps only these keys (`franchiseSettingsOf`), so a key the
 * validation pipe lets through unchecked is still never written.
 */
export class FranchiseSettingsDto {
  /** Printed under the bill (1–500 characters). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  receiptFooter?: string;

  /** Printed above the bill (1–200 characters). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  receiptHeader?: string;

  /** The order type a new sale starts as; null = by business type. */
  @IsOptional()
  @ApiProperty({
    enum: POS_DEFAULT_ORDER_TYPES,
    nullable: true,
    required: false,
  })
  @ValidateIf((_o, v) => v !== null)
  @IsIn(POS_DEFAULT_ORDER_TYPES)
  defaultOrderType?: PosDefaultOrderType | null;

  /** Service charge, percent (0–100, two decimals); 0 or null = none. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  serviceCharge?: number | null;

  /** Web app palette for the brand's outlets. */
  @IsOptional()
  @IsIn(BUSINESS_PALETTES)
  palette?: BusinessPalette;
}

/** The allowlisted keys, in one place for the service and the MCP tools. */
export const FRANCHISE_SETTINGS_KEYS = [
  'receiptFooter',
  'receiptHeader',
  'defaultOrderType',
  'serviceCharge',
  'palette',
] as const satisfies readonly (keyof FranchiseSettingsDto)[];

/**
 * Only the allowlisted keys of a validated settings object, without
 * `undefined`s. Anything else (an unknown key, a nested object) is dropped.
 */
export function franchiseSettingsOf(
  input: FranchiseSettingsDto | Record<string, unknown> | null | undefined,
): Partial<FranchiseSettingsDto> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== 'object') return out;
  const src = input as Record<string, unknown>;
  for (const key of FRANCHISE_SETTINGS_KEYS) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out as Partial<FranchiseSettingsDto>;
}
