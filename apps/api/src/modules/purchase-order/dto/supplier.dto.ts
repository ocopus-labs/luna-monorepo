import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  BANK_ACCOUNT_NUMBER_PATTERN,
  IFSC_PATTERN,
  INVENTORY_CATEGORIES,
  PAN_PATTERN,
  PINCODE_PATTERN,
  SUPPLIER_CODE_PATTERN,
  SUPPLIER_LIMITS,
  SUPPLIER_STATUSES,
} from '@ocopus/domain';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** An empty string clears the field (sent as null). */
const trimOrNull = ({ value }: { value: unknown }) => {
  if (value === null) return null;
  if (typeof value !== 'string') return value;
  const t = value.trim();
  return t === '' ? null : t;
};
/** Trimmed, uppercased; empty → null. */
const upperOrNull = ({ value }: { value: unknown }) => {
  const v = trimOrNull({ value });
  return typeof v === 'string' ? v.toUpperCase() : v;
};
/** Digits only (spaces typed in an account number are dropped). */
const digitsOnly = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '') : value;

/** A calendar date in the business's time zone (`2026-10-16`). */
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Supplier bank details (RX-02). Stored sealed (`encryptField`), shown back
 * only as the last 4 digits; the full details come from
 * `GET …/suppliers/:id/bank` (MANAGER+ and ACCOUNTANT, audited).
 */
export class SupplierBankInputDto {
  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.bankAccountHolder)
  holder?: string | null;

  /** 9–18 digits; spaces and dashes are dropped. */
  @Transform(digitsOnly)
  @IsString()
  @Matches(BANK_ACCOUNT_NUMBER_PATTERN, {
    message: 'Enter the account number: 9 to 18 digits.',
  })
  accountNumber: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(IFSC_PATTERN, { message: 'Enter an 11-character IFSC.' })
  ifsc: string;
}

/**
 * `POST …/suppliers` (PRD 09 INV-FR-18, BE-21; RX-02 supplier v2). Name
 * unique per business, case and spacing ignored; `code` unique per business,
 * case ignored. `taxId` is a GSTIN at launch (uppercased, checked by the
 * regime validator on the server); with a GSTIN the server takes `stateCode`
 * and `pan` from it (a different one sent is a 400).
 */
export class CreateSupplierDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(SUPPLIER_LIMITS.name)
  name: string;

  /** The business's own supplier code (`SUP-001`); uppercased. */
  @IsOptional()
  @Transform(upperOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.code)
  @Matches(SUPPLIER_CODE_PATTERN, {
    message: 'Use letters, digits, - _ / or . in the supplier code.',
  })
  code?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.contactPerson)
  contactPerson?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.phone)
  phone?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsEmail()
  @MaxLength(SUPPLIER_LIMITS.email)
  email?: string | null;

  /** Street address (building, street, area). */
  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.address)
  address?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.city)
  city?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(PINCODE_PATTERN, { message: 'Enter a 6-digit PIN code.' })
  pincode?: string | null;

  /**
   * GST state code (`27`). Taken from the GSTIN when there is one; needed
   * for an unregistered supplier so purchases get the right tax split.
   */
  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(/^[0-9]{2}$/, { message: 'Pick a state.' })
  stateCode?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SUPPLIER_LIMITS.categories)
  @IsIn(INVENTORY_CATEGORIES, { each: true })
  categories?: string[];

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.paymentTerms)
  paymentTerms?: string | null;

  /** Days of credit (0–365); bills fall due this long after the bill date. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(SUPPLIER_LIMITS.creditDaysMax)
  creditDays?: number | null;

  /** GSTIN (15 characters) at launch; uppercased before the check. */
  @IsOptional()
  @Transform(upperOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  taxId?: string | null;

  /** PAN; taken from the GSTIN when there is one. */
  @IsOptional()
  @Transform(upperOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(PAN_PATTERN, { message: 'Enter a 10-character PAN.' })
  pan?: string | null;

  /** Replace the bank details; `null` removes them. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @ValidateNested()
  @Type(() => SupplierBankInputDto)
  bank?: SupplierBankInputDto | null;

  /**
   * What the business owed this supplier at go-live, in the business
   * currency (negative: an advance paid). MANAGER+ only sees it back.
   */
  @ApiPropertyOptional({
    type: 'number',
    minimum: -SUPPLIER_LIMITS.openingBalanceMax,
    maximum: SUPPLIER_LIMITS.openingBalanceMax,
    description:
      'Opening payable in the business currency, 2 dp (negative: an advance paid). Not nullable: send 0 to clear.',
  })
  // Optional, but `null` is refused (400) rather than read as "unchanged".
  @ValidateIf((_, v) => v !== undefined)
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(-SUPPLIER_LIMITS.openingBalanceMax)
  @Max(SUPPLIER_LIMITS.openingBalanceMax)
  openingBalance?: number;

  /** The business date the opening balance is as of (`YYYY-MM-DD`). */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @Matches(DATE_KEY, { message: 'Use a date like 2026-04-01.' })
  openingBalanceOn?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.notes)
  notes?: string | null;

  @IsOptional()
  @IsIn(SUPPLIER_STATUSES)
  status?: (typeof SUPPLIER_STATUSES)[number];
}

/** `PATCH …/suppliers/:id`: same rules; fields left out are unchanged. */
export class UpdateSupplierDto extends PartialType(CreateSupplierDto) {}

/** `GET …/suppliers`. */
export class SupplierListQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsIn(SUPPLIER_STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

/** `GET …/suppliers/export` (CSV). */
export class SupplierExportQueryDto {
  @IsOptional()
  @IsIn(SUPPLIER_STATUSES)
  status?: string;
}

// ── Responses (BE-INV-20) ──────────────────────────────────────────────

export class SupplierDto {
  id: string;
  name: string;
  code: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  pincode: string | null;
  /** GST state code (`27`). */
  stateCode: string | null;
  categories: string[];
  paymentTerms: string | null;
  creditDays: number | null;
  taxId: string | null;
  pan: string | null;
  /** Last 4 digits of the bank account, or null when none is saved. */
  bankAccountLast4: string | null;
  /**
   * Opening payable (`"12500.00"`; negative = advance). Null for roles that
   * don't see money (STAFF).
   */
  openingBalance: string | null;
  openingBalanceOn: string | null;
  openingBalanceCurrency: string | null;
  notes: string | null;
  status: 'active' | 'inactive';
  /** Purchase orders that name it. */
  purchaseOrderCount: number;
  /**
   * RX-51: the brand supplier it is linked to (HQ › Suppliers), whose
   * managed fields (`BRAND_SUPPLIER_MANAGED_FIELDS`) it copies and can't
   * change here. Null for an outlet-only supplier.
   */
  brandSupplierId: string | null;
  /**
   * RX-51: head office manages it right now (the link is live: same brand,
   * franchise active, HQ may write here, Enterprise coverage). False = the
   * outlet edits every field itself.
   */
  brandManaged: boolean;
  createdAt: string;
  updatedAt: string;
}

export class SupplierListResponseDto {
  suppliers: SupplierDto[];
  total: number;
}

export class SupplierResponseDto {
  supplier: SupplierDto;
}

export class SupplierBankDetailsDto {
  holder: string | null;
  accountNumber: string;
  ifsc: string;
}

/** `GET …/suppliers/:id/bank`: `bank` is null when none is saved. */
export class SupplierBankResponseDto {
  bank: SupplierBankDetailsDto | null;
}
