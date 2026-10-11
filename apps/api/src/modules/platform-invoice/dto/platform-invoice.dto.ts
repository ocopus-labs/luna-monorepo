import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export const PLATFORM_INVOICE_KINDS = ['invoice', 'credit_note'] as const;
export const PLATFORM_SUPPLY_TYPES = ['intra', 'inter'] as const;
export const EINVOICE_STATUSES = [
  'not_required',
  'pending',
  'registered',
  'failed',
  'cancelled',
] as const;

/** One of our GST documents, as an owner's invoice row shows it. */
export class PlatformInvoiceSummaryDto {
  id: string;
  @ApiProperty({ enum: PLATFORM_INVOICE_KINDS })
  kind: (typeof PLATFORM_INVOICE_KINDS)[number];
  /** `OC/26-27/000123`. */
  number: string;
  issuedAt: Date;
  supplyFrom: Date | null;
  /** End of the billed period (exclusive). */
  supplyTo: Date | null;
  description: string;
  taxablePaise: number;
  /** CGST + SGST/UTGST + IGST. */
  taxPaise: number;
  totalPaise: number;
  currency: string;
}

/** Admin list row (BE-INV-09). No buyer name or GSTIN: open the PDF (audited). */
export class AdminPlatformInvoiceRowDto {
  id: string;
  @ApiProperty({ enum: PLATFORM_INVOICE_KINDS })
  kind: (typeof PLATFORM_INVOICE_KINDS)[number];
  number: string;
  financialYear: string;
  issuedAt: Date;
  businessId: string;
  businessName: string;
  businessSlug: string;
  businessType: string;
  /** The invoice a credit note is against. */
  originalNumber: string | null;
  b2b: boolean;
  @ApiProperty({ enum: PLATFORM_SUPPLY_TYPES })
  supplyType: (typeof PLATFORM_SUPPLY_TYPES)[number];
  /** GST state code, two digits. */
  placeOfSupplyState: string;
  placeOfSupplyName: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  currency: string;
  @ApiProperty({ enum: EINVOICE_STATUSES })
  einvoiceStatus: (typeof EINVOICE_STATUSES)[number];
  emailedAt: Date | null;
}

export class AdminPlatformInvoiceTotalsDto {
  count: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

export class AdminPlatformInvoiceListDto {
  invoices: AdminPlatformInvoiceRowDto[];
  nextCursor: string | null;
  /** Over the whole filter (not just this page); credit notes subtract. */
  totals: AdminPlatformInvoiceTotalsDto;
}

export class AdminPlatformInvoiceQueryDto {
  @IsOptional()
  @IsIn(PLATFORM_INVOICE_KINDS)
  kind?: (typeof PLATFORM_INVOICE_KINDS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(64)
  businessId?: string;

  /** Exact or leading part of a document number. */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  number?: string;

  /** Issued on or after (ISO date or instant). */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Issued before (exclusive). */
  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
