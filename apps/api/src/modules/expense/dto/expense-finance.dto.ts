import { IsOptional, IsString, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import type {
  ExpensePendingApprover,
  ExpensePaymentMethod,
  ExpenseStatus,
  RecurringFrequency,
} from '@ocopus/domain';

/**
 * Finance reads on expenses (PRD 13 §5.3, BE-FIN-05/-08/-16/-22/-33).
 * `from`/`to` are calendar dates (`YYYY-MM-DD`), both inclusive, compared
 * against the expense's own date (D9). `status` takes one status or a comma
 * list (`approved,paid`).
 */

// The regexes are written inline in each @Matches (not a shared constant) so
// the OpenAPI plugin documents them as the param's `pattern`.

export class ExpenseListQueryDto {
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** One status or a comma list: `pending`, `approved`, `paid`, `rejected`. */
  @IsOptional()
  @Matches(
    /^(pending|approved|paid|rejected)(,(pending|approved|paid|rejected))*$/,
    {
      message:
        'status must be pending, approved, paid or rejected (comma-separated for several)',
    },
  )
  status?: string;

  /** First day, inclusive (`YYYY-MM-DD`). Sent with `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  /** Last day, inclusive (`YYYY-MM-DD`). Sent with `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** Legacy alias of `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be a YYYY-MM-DD date',
  })
  startDate?: string;

  /** Legacy alias of `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be a YYYY-MM-DD date',
  })
  endDate?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export class ExpenseSummaryQueryDto {
  /** First day, inclusive (`YYYY-MM-DD`). Sent with `to`; omit both for all time. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** Legacy alias of `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be a YYYY-MM-DD date',
  })
  startDate?: string;

  /** Legacy alias of `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be a YYYY-MM-DD date',
  })
  endDate?: string;
}

export class ExpenseExportQueryDto {
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** One status or a comma list (`approved,paid` is what the books hold). */
  @IsOptional()
  @Matches(
    /^(pending|approved|paid|rejected)(,(pending|approved|paid|rejected))*$/,
    {
      message:
        'status must be pending, approved, paid or rejected (comma-separated for several)',
    },
  )
  status?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** Legacy alias of `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be a YYYY-MM-DD date',
  })
  startDate?: string;

  /** Legacy alias of `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be a YYYY-MM-DD date',
  })
  endDate?: string;
}

export class ExpensePageQueryDto {
  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

// ── Responses (BE-FIN-22) ──────────────────────────────────────────────

export class ExpensePersonDto {
  id: string;
  name: string | null;
}

export class ExpenseCategoryRefDto {
  id: string;
  name: string;
  /** `chart-1` … `chart-8`, or a legacy `#rrggbb`. */
  color: string;
  isActive: boolean;
}

/**
 * One expense. Amounts are numbers in major units of `currency`; dates are
 * calendar dates (`YYYY-MM-DD`, D9).
 */
export class ExpenseRowDto {
  id: string;
  categoryId: string;
  category: ExpenseCategoryRefDto;
  title: string;
  description: string | null;
  amount: number;
  currency: string;
  expenseDate: string;
  paymentMethod: ExpensePaymentMethod;
  vendorName: string | null;
  vendorContact: string | null;
  receiptUrl: string | null;
  receiptNumber: string | null;
  taxAmount: number | null;
  taxPercentage: number | null;
  /** A repeating template. */
  isRecurring: boolean;
  recurringFrequency: RecurringFrequency | null;
  recurringEndDate: string | null;
  /** Set on a copy the scheduler added from a template ("Auto-generated"). */
  recurringSourceId: string | null;
  tags: string[];
  status: ExpenseStatus;
  notes: string | null;
  rejectionReason: string | null;
  /**
   * Who has to decide on a pending expense (D8): `owner` for a manager's,
   * `manager_or_owner` for a staff member's. Null unless pending.
   */
  pendingApprover: ExpensePendingApprover | null;
  createdBy: ExpensePersonDto;
  createdAt: Date;
  /** Who approved or rejected it. */
  approvedBy: ExpensePersonDto | null;
  approvedAt: Date | null;
  paidBy: ExpensePersonDto | null;
  paidAt: Date | null;
  updatedAt: Date;
}

export class ExpenseStatusCountsDto {
  all: number;
  pending: number;
  approved: number;
  paid: number;
  rejected: number;
}

export class ExpenseListResponseDto {
  expenses: ExpenseRowDto[];
  total: number;
  /** Counts per status for the same filters, ignoring `status` (the tabs). */
  counts: ExpenseStatusCountsDto;
  currency: string;
  /**
   * `own` when the list is narrowed to the caller's own expenses (STAFF:
   * they never see what others spent); `all` for the whole business.
   */
  scope: 'all' | 'own';
}

export class ExpensePendingResponseDto {
  /** Oldest first. */
  expenses: ExpenseRowDto[];
  total: number;
  currency: string;
}

export class ExpenseResponseDto {
  expense: ExpenseRowDto;
}

export class ExpenseMutationResponseDto {
  message: string;
  expense: ExpenseRowDto;
}

export class ExpenseMessageResponseDto {
  message: string;
}

export class ExpenseCategoryTotalDto {
  categoryId: string;
  name: string;
  color: string;
  /** Pending + approved + paid in the range; rejected never counts (BE-FIN-08). */
  amount: number;
  count: number;
}

export class ExpenseMonthTotalDto {
  /** `YYYY-MM`. */
  month: string;
  /** Pending + approved + paid. */
  amount: number;
  pendingAmount: number;
  approvedAmount: number;
  paidAmount: number;
}

/**
 * Expense totals for a range (BE-FIN-08). `totalAmount` is pending + approved
 * + paid; rejected spend is apart in `rejectedAmount` and never in the
 * category or monthly figures. Aggregated in SQL in minor units.
 */
export class ExpenseSummaryDto {
  /** Null when no range was sent (all time). */
  from: string | null;
  to: string | null;
  currency: string;
  asOf: string;
  totalAmount: number;
  pendingAmount: number;
  approvedAmount: number;
  paidAmount: number;
  rejectedAmount: number;
  counts: ExpenseStatusCountsDto;
  /** By category, largest first, rejected excluded. */
  categories: ExpenseCategoryTotalDto[];
  /** Legacy: category name → amount (same figures as `categories`). */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  categoryBreakdown: Record<string, number>;
  /** By calendar month of the expense date, oldest first, rejected excluded. */
  monthlyTrend: ExpenseMonthTotalDto[];
}

export class ExpenseSummaryResponseDto {
  summary: ExpenseSummaryDto;
}

export class ExpenseCategoryRowDto {
  id: string;
  name: string;
  description: string | null;
  color: string;
  icon: string | null;
  isActive: boolean;
  /** Expenses filed under it (a delete hides it instead when > 0). */
  expenseCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export class ExpenseCategoryListResponseDto {
  categories: ExpenseCategoryRowDto[];
}

export class ExpenseCategoryResponseDto {
  category: ExpenseCategoryRowDto;
}

export class ExpenseCategoryMutationResponseDto {
  message: string;
  category: ExpenseCategoryRowDto;
}

export class ExpenseCategoryDeleteResponseDto {
  message: string;
  /** `hidden` when expenses use it (soft delete), `deleted` otherwise. */
  outcome: 'hidden' | 'deleted';
}
