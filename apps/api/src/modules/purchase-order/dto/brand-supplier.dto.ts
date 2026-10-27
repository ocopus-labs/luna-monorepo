import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiProperty, OmitType, PartialType } from '@nestjs/swagger';
import {
  BRAND_SUPPLIER_LINK_STATES,
  BRAND_SUPPLIER_SKIP_REASONS,
  SUPPLIER_STATUSES,
} from '@ocopus/domain';
import { CreateSupplierDto } from './supplier.dto';

/** Outlets one link call may name. */
export const BRAND_SUPPLIER_LINK_MAX = 200;

/**
 * `POST /franchise/:franchiseId/suppliers` (RX-51): a supplier on the brand's
 * master. Same fields and rules as an outlet supplier (RX-02), without the
 * opening balance: payables are each outlet's own.
 */
export class CreateBrandSupplierDto extends OmitType(CreateSupplierDto, [
  'openingBalance',
  'openingBalanceOn',
] as const) {}

/** `PATCH /franchise/:franchiseId/suppliers/:id`: copied to every linked outlet. */
export class UpdateBrandSupplierDto extends PartialType(
  CreateBrandSupplierDto,
) {}

/** `POST …/suppliers/:id/links`: link (or re-sync) these outlets. */
export class LinkBrandSupplierDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BRAND_SUPPLIER_LINK_MAX)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  businessIds: string[];
}

/** `GET /franchise/:franchiseId/suppliers`. */
export class BrandSupplierListQueryDto {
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

// ── Responses ──────────────────────────────────────────────────────────

/** One outlet supplier linked to a brand supplier. */
export class BrandSupplierLinkDto {
  businessId: string;
  /** The outlet's name. */
  outletName: string;
  /** The outlet's own supplier (its payables stay there). */
  supplierId: string;
  @ApiProperty({ enum: BRAND_SUPPLIER_LINK_STATES })
  state: (typeof BRAND_SUPPLIER_LINK_STATES)[number];
  syncedAt: string | null;
}

export class BrandSupplierDto {
  id: string;
  name: string;
  code: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  pincode: string | null;
  stateCode: string | null;
  categories: string[];
  paymentTerms: string | null;
  creditDays: number | null;
  taxId: string | null;
  pan: string | null;
  /** Last 4 digits; null when none, or for HQ roles that don't see money. */
  bankAccountLast4: string | null;
  notes: string | null;
  @ApiProperty({ enum: SUPPLIER_STATUSES })
  status: 'active' | 'inactive';
  /** Bumped on every edit. */
  version: number;
  /** Linked outlets in the caller's scope. */
  @ApiProperty({ type: [BrandSupplierLinkDto] })
  links: BrandSupplierLinkDto[];
  createdAt: string;
  updatedAt: string;
}

/** An outlet the brand master can be linked into, or why not. */
export class BrandSupplierOutletDto {
  businessId: string;
  name: string;
  @ApiProperty({ enum: ['store', 'warehouse'] })
  kind: string;
  eligible: boolean;
  @ApiProperty({ enum: BRAND_SUPPLIER_SKIP_REASONS, nullable: true })
  reason: (typeof BRAND_SUPPLIER_SKIP_REASONS)[number] | null;
}

export class BrandSupplierListResponseDto {
  @ApiProperty({ type: [BrandSupplierDto] })
  suppliers: BrandSupplierDto[];
  total: number;
  @ApiProperty({ type: [BrandSupplierOutletDto] })
  outlets: BrandSupplierOutletDto[];
  /** The caller is the franchise owner and HQ is writable (RX-36). */
  canEdit: boolean;
}

/** What a link, a push or an unlink did at one outlet. */
export class BrandSupplierOutletResultDto {
  businessId: string;
  name: string;
  @ApiProperty({
    enum: ['created', 'adopted', 'synced', 'unchanged', 'unlinked', 'skipped'],
  })
  status:
    'created' | 'adopted' | 'synced' | 'unchanged' | 'unlinked' | 'skipped';
  @ApiProperty({ enum: BRAND_SUPPLIER_SKIP_REASONS, nullable: true })
  reason: (typeof BRAND_SUPPLIER_SKIP_REASONS)[number] | null;
  /** The outlet's supplier, when there is one. */
  supplierId: string | null;
}

export class BrandSupplierResponseDto {
  supplier: BrandSupplierDto;
  /** Per linked outlet, after an edit or a link. */
  @ApiProperty({ type: [BrandSupplierOutletResultDto] })
  results: BrandSupplierOutletResultDto[];
}
