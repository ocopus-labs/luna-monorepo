/**
 * Response shapes for customers phase A (customers-brief §5.1-5.2), for the
 * OpenAPI document. Money is a number in the business currency, rounded to
 * the paisa; every figure is a server figure. STAFF list rows carry
 * `phone`/`email` as null and only the masked forms (D8).
 */

import { ApiProperty } from '@nestjs/swagger';
import { CustomerAddressDto } from './create-customer.dto';

export class CustomerListRowDto {
  id: string;
  name: string;
  /** active | inactive | erased */
  status: string;
  tags: string[];
  /** Full E.164 phone for managers; null for STAFF and erased rows. */
  phone: string | null;
  /** Full email for managers; null for STAFF. */
  email: string | null;
  /** `•••• 3210` (empty when erased). */
  phoneMasked: string;
  /** `a•••@gmail.com` (empty when none). */
  emailMasked: string;
  hasEmail: boolean;
  /** Email marketing consent: granted | withdrawn | unsubscribed | null (none). */
  emailConsent: string | null;
  /** Completed orders. */
  visits: number;
  /** Spend on completed, paid orders net of refunds. Null for STAFF (no money figures). */
  spendNet: number | null;
  lastVisitAt: string | null;
  /** Loyalty balance; null when loyalty is off. */
  points: number | null;
  tierName: string | null;
  createdAt: string;
  erasedAt: string | null;
}

export class CustomerListResponseDto {
  customers: CustomerListRowDto[];
  total: number;
  limit: number;
  offset: number;
  /** How a search term was read: name | phone | email | partial_contact. */
  searchKind: string | null;
  loyaltyOn: boolean;
  /** True when contact details in the rows are masked (STAFF). */
  contactMasked: boolean;
}

export class CustomerStatsDto {
  total: number;
  active: number;
  inactive: number;
  newThisMonth: number;
  returning90dPct: number;
  emailSubscribers: number;
  loyaltyMembers: number | null;
  possibleDuplicates: number;
}

export class CustomerStatsResponseDto {
  stats: CustomerStatsDto;
}

/** UI-4e: one month of the "who comes back" chart (counts only). */
export class CustomerActivityMonthDto {
  /** `YYYY-MM` on the business calendar. */
  month: string;
  /** Customers whose first completed order was this month. */
  newCustomers: number;
  /** Customers with a completed order this month and an earlier one before it. */
  returningCustomers: number;
}

/** UI-4e: customers by time since their last visit × how many visits (counts only). */
export class CustomerActivityCellDto {
  @ApiProperty({ enum: ['r30', 'r90', 'r180', 'r365', 'older'] })
  recency: 'r30' | 'r90' | 'r180' | 'r365' | 'older';
  @ApiProperty({ enum: ['f1', 'f2', 'f4', 'f10'] })
  frequency: 'f1' | 'f2' | 'f4' | 'f10';
  customers: number;
}

/** UI-4e: the customers page's charts. No names, contacts or money. */
export class CustomerActivityResponseDto {
  /** The last six months, oldest first, zeros filled. */
  @ApiProperty({ type: [CustomerActivityMonthDto] })
  months: CustomerActivityMonthDto[];
  /** Every recency × frequency pair (5 × 4), zeros filled. */
  @ApiProperty({ type: [CustomerActivityCellDto] })
  recency: CustomerActivityCellDto[];
  /** Listed customers with no completed order. */
  neverVisited: number;
  /** Listed customers with at least one completed order. */
  withVisits: number;
}

/** A decrypted customer record (create/update/lookup). */
export class CustomerRecordDto {
  id: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  name: string;
  phone: string;
  email: string | null;
  taxId: string | null;
  address: CustomerAddressDto | null;
  notes: string | null;
  tags: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
}

export class CustomerRecordResponseDto {
  message?: string;
  customer: CustomerRecordDto;
  consentRecorded?: boolean;
}

export class CustomerProfileRecordDto {
  id: string;
  name: string;
  status: string;
  phone: string | null;
  phoneMasked: string;
  email: string | null;
  address: CustomerAddressDto | null;
  taxId: string | null;
  tags: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  erasedAt: string | null;
}

export class CustomerFiguresDto {
  /** Null for STAFF (no money figures). */
  spendNet: number | null;
  orders: number;
  /** Null for STAFF (no money figures). */
  avgOrder: number | null;
  lastVisitAt: string | null;
  firstVisitAt: string | null;
}

export class CustomerEmailConsentDto {
  state: string;
  source: string;
  updatedAt: string;
}

export class CustomerLoyaltySummaryDto {
  points: number;
  lifetimePoints: number;
  tierName: string | null;
}

export class CustomerProfileResponseDto {
  customer: CustomerProfileRecordDto;
  figures: CustomerFiguresDto;
  emailConsent: CustomerEmailConsentDto | null;
  loyalty: CustomerLoyaltySummaryDto | null;
  loyaltyOn: boolean;
  /** The caller may merge, erase, export and record consent. */
  canManage: boolean;
}

export class CustomerOrderRowDto {
  id: string;
  orderNumber: string;
  /** The day's bill number ("#23"); null before one is given. */
  @ApiProperty({ type: Number, nullable: true })
  dailyNumber: number | null;
  /** The invoice number once the order is invoiced. */
  @ApiProperty({ type: String, nullable: true })
  invoiceNumber: string | null;
  orderType: string;
  status: string;
  paymentStatus: string;
  /** Null for STAFF (no money figures). */
  total: number | null;
  createdAt: string;
}

export class CustomerOrdersResponseDto {
  orders: CustomerOrderRowDto[];
  total: number;
}

export class CustomerConsentStateDto {
  channel: string;
  purpose: string;
  state: string;
  source: string;
  noticeVersion: string;
  updatedAt: string;
  updatedByName: string | null;
}

export class CustomerConsentEventDto {
  id: string;
  channel: string;
  fromState: string | null;
  toState: string;
  source: string;
  noticeVersion: string;
  actorName: string | null;
  actorRole: string | null;
  createdAt: string;
}

export class CustomerConsentListResponseDto {
  consents: CustomerConsentStateDto[];
  events: CustomerConsentEventDto[];
}

export class RecordCustomerConsentResponseDto extends CustomerConsentListResponseDto {
  changed: boolean;
}

export class CustomerConsentNoticeDto {
  version: string;
  text: string;
}

export class DuplicateCustomerRefDto {
  id: string;
  name: string;
  phoneMasked: string;
  createdAt: string;
}

export class DuplicatePairDto {
  a: DuplicateCustomerRefDto;
  b: DuplicateCustomerRefDto;
  /** same_email | same_name_phone_last4 */
  reason: string;
}

export class DuplicatePairsResponseDto {
  pairs: DuplicatePairDto[];
}

export class MergeSideDto {
  id: string;
  name: string;
  phone: string;
  phoneMasked: string;
  email: string | null;
  address: CustomerAddressDto | null;
  taxId: string | null;
  tags: string[];
  notes: string | null;
  createdAt: string;
  orders: number;
  spendNet: number;
  points: number;
  tierName: string | null;
  emailConsent: string | null;
}

export class MergeOutcomeDto {
  orders: number;
  points: number;
  emailConsent: string | null;
  /** Which side the resulting email consent comes from. */
  emailConsentFrom: string;
  tags: string[];
}

export class MergeBlockersDto {
  openOrders: number;
  referralBetween: boolean;
}

export class MergePreviewResponseDto {
  survivor: MergeSideDto;
  duplicate: MergeSideDto;
  result: MergeOutcomeDto;
  blockers: MergeBlockersDto;
}

export class MergeMovedDto {
  orders: number;
  appointments: number;
  recipients: number;
  referrals: number;
  loyaltyPoints: number;
  consentChannels: number;
}

export class MergeResultResponseDto {
  mergeId: string;
  survivorId: string;
  mergedId: string;
  moved: MergeMovedDto;
  replayed: boolean;
}

export class EraseResultResponseDto {
  erased: boolean;
  customerId: string;
  consentsWithdrawn: number;
  pointsZeroed: number;
  orders: number;
  payments: number;
  deliveries: number;
  receipts: number;
  reservations: number;
  waitlist: number;
  /** Orders whose invoice kept the recipient's name and address (CGST Rule 46). */
  statutoryInvoicesKept: number;
  /** 1 when the buyer's GSTIN stays for invoices inside their term. */
  gstinsKept: number;
  /** The ledger request this erase closed or recorded (compliance PR-4). */
  requestReference: string | null;
}

export class TopCustomerDto {
  id: string;
  name: string;
  orderCount: number;
  totalSpent: number;
  lastOrderDate: string;
}

export class CustomerInsightsResponseDto {
  totalCustomers: number;
  newThisMonth: number;
  avgClv: number;
  maxClv: number;
  retentionRate: number;
  repeatCustomers: number;
  topCustomers: TopCustomerDto[];
}

/** The per-customer data-subject export (JSON download). */
export class CustomerDataExportDto {
  exportedAt: string;
  business: string | null;
  /** The ledger request this export closed or recorded (compliance PR-4). */
  requestReference: string | null;
  profile: Record<string, unknown>;
  consent: CustomerConsentListResponseDto;
  loyalty: Record<string, unknown> | null;
  orders: CustomerOrderRowDto[];
  appointments: Record<string, unknown>[];
  couponRedemptions: Record<string, unknown>[];
  /** Campaign sends: campaign name, status, sent time, exclusion reason. */
  marketingEmails: Record<string, unknown>[];
  /** Reservations found by the guest's phone (compliance PR-4). */
  reservations: Record<string, unknown>[];
  /** Waitlist entries found by the guest's phone. */
  waitlist: Record<string, unknown>[];
  /** Delivery contact copies of the guest's orders. */
  deliveries: Record<string, unknown>[];
  /** Where receipts were sent. */
  receipts: Record<string, unknown>[];
}

export class CustomerLookupDto {
  id: string;
  name: string;
  status: string;
  /** The E.164 number that was looked up. */
  phone: string;
  phoneMasked: string;
}

export class CustomerLookupResponseDto {
  /** CQ-22: null when no live customer of this business has the number. */
  @ApiProperty({ type: CustomerLookupDto, nullable: true })
  customer: CustomerLookupDto | null;
}
