import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';
import {
  INVENTORY_CATEGORIES,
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

/**
 * `POST …/suppliers` (PRD 09 INV-FR-18, BE-21). Name unique per business,
 * case and spacing ignored; `taxId` is a GSTIN at launch (uppercased, checked
 * by the regime validator on the server).
 */
export class CreateSupplierDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(SUPPLIER_LIMITS.name)
  name: string;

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

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.address)
  address?: string | null;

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

  /** GSTIN (15 characters) at launch; uppercased before the check. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    const v = trimOrNull({ value });
    return typeof v === 'string' ? v.toUpperCase() : v;
  })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  taxId?: string | null;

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
export class UpdateSupplierDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(SUPPLIER_LIMITS.name)
  name?: string;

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

  @IsOptional()
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(SUPPLIER_LIMITS.address)
  address?: string | null;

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

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    const v = trimOrNull({ value });
    return typeof v === 'string' ? v.toUpperCase() : v;
  })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  taxId?: string | null;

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

// ── Responses (BE-INV-20) ──────────────────────────────────────────────

export class SupplierDto {
  id: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  categories: string[];
  paymentTerms: string | null;
  taxId: string | null;
  notes: string | null;
  status: 'active' | 'inactive';
  /** Purchase orders that name it. */
  purchaseOrderCount: number;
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
