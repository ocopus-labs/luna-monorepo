import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  STORED_VALUE_FUNDING_METHODS,
  VOUCHER_STATUSES,
  VOUCHER_VOID_SETTLEMENTS,
  type StoredValueFundingMethod,
  type VoucherVoidSettlement,
} from '@ocopus/domain';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[A-Za-z0-9_.:-]+$/;
/** A card slip or UPI reference: letters and digits only (no UPI id or email). */
const REFERENCE = /^[A-Za-z0-9/-]*$/;

// ── Requests ───────────────────────────────────────────────────────────

/** RX-48: money into a customer's store credit wallet at the counter. */
export class WalletTopUpDto {
  /** 1 to 2,00,000 (STORED_VALUE_MAX_AMOUNT), whole paise. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(200_000)
  amount: number;

  /** Cash goes into the open drawer (it must be open); card and UPI don't. */
  @IsIn(STORED_VALUE_FUNDING_METHODS)
  method: StoredValueFundingMethod;

  /** Card slip or UPI reference (letters, digits, `/`, `-`). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(REFERENCE)
  reference?: string;

  /**
   * Client-minted key (a UUID), resent unchanged on every retry: a retry
   * returns the top-up the first request recorded, never a second one.
   */
  @IsString()
  @Length(8, 100)
  @Matches(KEY)
  idempotencyKey: string;
}

/** RX-48: sell a gift voucher. The code comes back once, in the response. */
export class IssueVoucherDto {
  /** The voucher's value: 1 to 2,00,000, whole paise. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(200_000)
  amount: number;

  @IsIn(STORED_VALUE_FUNDING_METHODS)
  method: StoredValueFundingMethod;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(REFERENCE)
  reference?: string;

  /**
   * Last day it can be spent (business calendar, `YYYY-MM-DD`; it expires at
   * the end of that day). Leave out for no expiry. Within 5 years.
   */
  @IsOptional()
  @Matches(DATE)
  expiresOn?: string;

  @IsString()
  @Length(8, 100)
  @Matches(KEY)
  idempotencyKey: string;
}

/** RX-48: a voucher's balance by its code (POST, so the code stays out of URLs and logs). */
export class CheckVoucherDto {
  @IsString()
  @MaxLength(40)
  code: string;
}

/** RX-48: cancel a voucher (MANAGER+). */
export class VoidVoucherDto {
  /** `cash` back out of the drawer, `card`/`upi` back outside the app, or `forfeit`. */
  @IsIn(VOUCHER_VOID_SETTLEMENTS)
  settlement: VoucherVoidSettlement;

  /** Why (required; contact details are removed before it is stored). */
  @IsString()
  @Length(3, 300)
  reason: string;
}

/** RX-48: a lost code: a new code carries the balance (MANAGER+). */
export class ReplaceVoucherDto {
  @IsString()
  @Length(3, 300)
  reason: string;
}

export class VoucherListQueryDto {
  @IsOptional()
  @IsIn(VOUCHER_STATUSES)
  status?: (typeof VOUCHER_STATUSES)[number];

  /** `GV-0012` or `12`. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class WalletListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class WalletStatementQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

// ── Responses ──────────────────────────────────────────────────────────

/** RX-48: a customer's store credit as the till sees it (balance only). */
export class WalletBalanceDto {
  customerId: string;
  /** The customer has a wallet (false: never topped up or credited). */
  exists: boolean;
  currency: string;
  balance: string;
}

export class WalletEntryDto {
  id: string;
  kind: string;
  /** Signed: + in, − out. */
  amount: string;
  balanceAfter: string;
  method: string | null;
  orderId: string | null;
  /** The bill's number, when the entry belongs to one. */
  orderNumber: string | null;
  invoiceNumber: string | null;
  returnId: string | null;
  createdAt: Date;
}

export class WalletStatementDto extends WalletBalanceDto {
  entries: WalletEntryDto[];
  total: number;
}

export class WalletTopUpResponseDto {
  wallet: WalletBalanceDto;
  entry: WalletEntryDto;
  /** Cash and no drawer open is refused, so this is false only for card/UPI. */
  drawerRecorded?: boolean;
  idempotentReplay?: boolean;
}

export class WalletListItemDto {
  customerId: string;
  /** The customer's name for the row (from the encrypted customer; never stored here). */
  customerName: string | null;
  balance: string;
  updatedAt: Date;
}

export class WalletListResponseDto {
  wallets: WalletListItemDto[];
  total: number;
  currency: string;
  /** Σ balances: what the business owes in store credit. */
  liability: string;
}

export class VoucherDto {
  id: string;
  /** `GV-0001`. */
  number: string;
  currency: string;
  faceValue: string;
  balance: string;
  /** VOUCHER_STATUSES, plus `used` (active, nothing left) and the derived expiry. */
  status: string;
  /** Spendable now (active, not expired, has a balance). */
  spendable: boolean;
  expiresAt: Date | null;
  method: string | null;
  issuedAt: Date;
  /** The voucher this one replaced (a lost code). */
  replacedFromNumber: string | null;
  closedAt: Date | null;
  closedAmount: string | null;
  voidSettlement: string | null;
}

export class VoucherEntryDto {
  kind: string;
  amount: string;
  balanceAfter: string;
  orderId: string | null;
  orderNumber: string | null;
  createdAt: Date;
}

export class VoucherDetailDto extends VoucherDto {
  voidReason: string | null;
  entries: VoucherEntryDto[];
}

/** The one response that carries the code: print it now, it is never shown again. */
export class IssuedVoucherDto {
  voucher: VoucherDto;
  /** `ABCDE-FGHJK-MNPQ7`. Not stored; absent on an idempotent replay. */
  code?: string;
  drawerRecorded?: boolean;
  idempotentReplay?: boolean;
}

export class VoucherCheckDto {
  number: string;
  currency: string;
  balance: string;
  status: string;
  spendable: boolean;
  expiresAt: Date | null;
}

export class VoucherListResponseDto {
  vouchers: VoucherDto[];
  total: number;
  currency: string;
  /** Σ balances of active, unexpired vouchers: what the business owes. */
  liability: string;
  /** Active vouchers past their expiry the sweep hasn't closed yet. */
  awaitingExpiry: string;
}

export class StoredValueSummaryDto {
  currency: string;
  walletLiability: string;
  walletsWithBalance: number;
  voucherLiability: string;
  vouchersOutstanding: number;
  /** Total of both: the liability the books hold. */
  totalLiability: string;
}
