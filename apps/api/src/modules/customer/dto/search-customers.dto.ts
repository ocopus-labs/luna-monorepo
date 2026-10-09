import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const CUSTOMER_LIST_STATUS_FILTERS = [
  'active',
  'inactive',
  'erased',
] as const;
export const CUSTOMER_CONSENT_FILTERS = [
  'subscribed',
  'none',
  'unsubscribed',
] as const;

/** Filters shared by `GET …/customers` (query) and `POST …/search` (body). */
export class CustomerListQueryDto {
  @IsOptional()
  @IsIn([...CUSTOMER_LIST_STATUS_FILTERS])
  status?: (typeof CUSTOMER_LIST_STATUS_FILTERS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(40)
  tag?: string;

  /** Email marketing consent (managers only; ignored for STAFF). */
  @IsOptional()
  @IsIn([...CUSTOMER_CONSENT_FILTERS])
  consent?: (typeof CUSTOMER_CONSENT_FILTERS)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/**
 * Search by name, or by the FULL phone number or email address (D9). Sent in
 * a POST body so a phone or email never lands in a URL, an access log or the
 * browser history.
 */
export class SearchCustomersDto extends CustomerListQueryDto {
  @IsString()
  @MaxLength(255)
  term: string;
}
