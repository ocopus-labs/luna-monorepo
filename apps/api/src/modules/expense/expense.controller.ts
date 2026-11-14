import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  NotFoundException,
  HttpStatus,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiProduces,
  ApiQuery,
} from '@nestjs/swagger';
import { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { ExpenseService } from './expense.service';
import {
  CreateExpenseCategoryDto,
  UpdateExpenseCategoryDto,
  CreateExpenseDto,
  UpdateExpenseDto,
  UpdateExpenseRecurrenceDto,
  ApproveExpenseDto,
  RejectExpenseDto,
  MarkAsPaidDto,
  ExpenseListQueryDto,
  ExpenseSummaryQueryDto,
  ExpenseExportQueryDto,
  ExpensePageQueryDto,
  ExpenseListResponseDto,
  ExpensePendingResponseDto,
  ExpenseResponseDto,
  ExpenseMutationResponseDto,
  ExpenseMessageResponseDto,
  ExpenseSummaryResponseDto,
  ExpenseCategoryListResponseDto,
  ExpenseCategoryResponseDto,
  ExpenseCategoryMutationResponseDto,
  ExpenseCategoryDeleteResponseDto,
} from './dto';
import {
  AllowClosingBusiness,
  BusinessRoles,
  generateCsv,
  RequireBusinessFeature,
  Sanitize,
  clampPagination,
  UserSession,
} from 'src/lib/common';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { USER_ROLES, canSeeRevenue } from 'src/lib/auth/roles.constants';

/** Add an expense: everyone who works the floor, never the accountant (D3). */
const EXPENSE_CREATE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

/** Edit, approve, reject, the queue, categories: MANAGER+ (BE-FIN-29 adds SA). */
const EXPENSE_MANAGE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/** Mark paid, delete: owners. */
const EXPENSE_OWNER_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
] as const;

/** Export: MANAGER+ and ACCOUNTANT (D3). */
const EXPENSE_EXPORT_ROLES = [
  ...EXPENSE_MANAGE_ROLES,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * Business-wide expense figures (the summary and category totals): the money
 * roles, MANAGER+ and ACCOUNTANT (`canSeeRevenue`). STAFF see no totals.
 */
const EXPENSE_SUMMARY_ROLES = [
  ...EXPENSE_MANAGE_ROLES,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * Whose expenses the caller may read. Money roles read the whole business;
 * everyone else (STAFF, or an unknown role) reads only the rows they
 * submitted, so the floor never sees what others spent.
 */
const ownRowsOnly = (req: AuditRequest, session: UserSession) =>
  canSeeRevenue(req?.businessUser?.role) ? undefined : session.user.id;

type AuditRequest = {
  businessUser?: { role?: string };
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
};

const ctxOf = (req: AuditRequest) => {
  const ua = req?.headers?.['user-agent'];
  return {
    ipAddress: req?.ip,
    userAgent: Array.isArray(ua) ? ua[0] : ua,
  };
};

/**
 * Expenses (PRD 13 §5.3). Lists and single rows are open to every member of a
 * business with the `expenses` feature, but STAFF get only the expenses they
 * submitted; the summary is for the money roles. Writes per the role matrix
 * in finance-brief §3 (ACCOUNTANT is read-only and may export, D3).
 */
@Controller('business/:businessId/expenses')
@UsePipes(new ValidationPipe({ transform: true }))
@Sanitize()
@RequireBusinessFeature('expenses')
export class ExpenseController {
  constructor(private expenseService: ExpenseService) {}

  // ============ CATEGORY ENDPOINTS ============

  @Post('categories')
  @ApiCreatedResponse({ type: ExpenseCategoryMutationResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async createCategory(
    @Param('businessId') businessId: string,
    @Body() dto: CreateExpenseCategoryDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const category = await this.expenseService.createCategory(
      businessId,
      dto,
      session.user.id,
      ctxOf(req),
    );
    return { message: 'Expense category created', category };
  }

  /** Active categories; `all=true` includes hidden ones (the categories dialog). */
  @Get('categories')
  @ApiOkResponse({ type: ExpenseCategoryListResponseDto })
  @ApiQuery({ name: 'all', required: false, enum: ['true', 'false'] })
  async findAllCategories(
    @Param('businessId') businessId: string,
    @Query('all') all?: string,
  ) {
    const categories = await this.expenseService.findAllCategories(
      businessId,
      all !== 'true',
    );
    return { categories };
  }

  @Get('categories/:id')
  @ApiOkResponse({ type: ExpenseCategoryResponseDto })
  async findCategoryById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
  ) {
    const category = await this.expenseService.findCategoryByIdOrFail(
      businessId,
      id,
    );
    return { category };
  }

  @Patch('categories/:id')
  @ApiOkResponse({ type: ExpenseCategoryMutationResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async updateCategory(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseCategoryDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const category = await this.expenseService.updateCategory(
      businessId,
      id,
      dto,
      session.user.id,
      ctxOf(req),
    );
    return { message: 'Expense category updated', category };
  }

  /** Hidden (soft) when expenses use it, deleted otherwise. */
  @Delete('categories/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ExpenseCategoryDeleteResponseDto })
  @BusinessRoles(...EXPENSE_OWNER_ROLES)
  async deleteCategory(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const { outcome } = await this.expenseService.deleteCategory(
      businessId,
      id,
      session.user.id,
      ctxOf(req),
    );
    return {
      message:
        outcome === 'hidden'
          ? 'Expense category hidden: expenses still use it'
          : 'Expense category deleted',
      outcome,
    };
  }

  // ============ EXPENSE ENDPOINTS ============

  @Post()
  @ApiCreatedResponse({ type: ExpenseMutationResponseDto })
  @BusinessRoles(...EXPENSE_CREATE_ROLES)
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateExpenseDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.create(
      businessId,
      dto,
      session.user.id,
      ctxOf(req),
      req?.businessUser?.role,
    );
    return {
      message:
        expense.status === 'paid'
          ? 'Expense added and paid'
          : expense.status === 'approved'
            ? 'Expense added and approved'
            : 'Expense added',
      expense,
    };
  }

  /**
   * A page of expenses (newest date first) with per-status counts for the
   * tabs. `from`/`to` are inclusive calendar dates (BE-FIN-05, D9). STAFF
   * get only their own rows, and the counts cover only those.
   */
  @Get()
  @ApiOkResponse({ type: ExpenseListResponseDto })
  async findAll(
    @Param('businessId') businessId: string,
    @Query() query: ExpenseListQueryDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const pagination = clampPagination(query.limit, query.offset);
    return this.expenseService.findAll(businessId, {
      createdBy: ownRowsOnly(req, session),
      categoryId: query.categoryId,
      status: query.status,
      from: query.from ?? query.startDate,
      to: query.to ?? query.endDate,
      limit: pagination.limit,
      offset: pagination.offset,
    });
  }

  /**
   * CSV of expenses (BE-FIN-16): every matching row (413 `EXPORT_TOO_LARGE`
   * past the limit), `status` as a comma list, calendar dates, currency
   * column. ACCOUNTANT may download it (D3).
   */
  @Get('export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV of the matching expenses.',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  @BusinessRoles(...EXPENSE_EXPORT_ROLES)
  async exportExpenses(
    @Param('businessId') businessId: string,
    @Query() query: ExpenseExportQueryDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
    @Res() res: Response,
  ) {
    const { rows, range, timeZone } = await this.expenseService.exportExpenses(
      businessId,
      {
        categoryId: query.categoryId,
        status: query.status,
        from: query.from ?? query.startDate,
        to: query.to ?? query.endDate,
      },
    );

    const headers = [
      'Date',
      'Title',
      'Category',
      'Vendor',
      'Receipt no.',
      'Payment method',
      'Status',
      'Currency',
      'Amount',
      'Tax',
      'Added by',
      'Approved by',
      'Repeats',
    ];
    const csvRows = rows.map((e) => [
      e.expenseDate,
      e.title,
      e.category.name,
      e.vendorName ?? '',
      e.receiptNumber ?? '',
      e.paymentMethod,
      e.status,
      e.currency,
      e.amount.toFixed(2),
      e.taxAmount === null ? '' : e.taxAmount.toFixed(2),
      e.createdBy.name ?? '',
      e.status === 'approved' || e.status === 'paid'
        ? (e.approvedBy?.name ?? '')
        : '',
      e.isRecurring ? (e.recurringFrequency ?? '') : '',
    ]);

    const csv = generateCsv(headers, csvRows);
    // BE-FIN-30: who exported which range, never the rows themselves.
    await this.expenseService.recordExport({
      businessId,
      userId: session.user.id,
      kind: 'expenses',
      from: range?.from ?? null,
      to: range?.to ?? null,
      format: 'csv',
      rows: rows.length,
      ...ctxOf(req),
    });
    const stamp = range
      ? `${range.from}_to_${range.to}`
      : formatDateOnlyInTz(new Date(), timeZone);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="expenses-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv);
  }

  /**
   * Totals for a range (BE-FIN-08): pending + approved + paid, rejected
   * apart, by category and by month. Omit `from`/`to` for all time. Money
   * roles only: STAFF never see expense totals.
   */
  @Get('summary')
  @ApiOkResponse({ type: ExpenseSummaryResponseDto })
  @BusinessRoles(...EXPENSE_SUMMARY_ROLES)
  async getSummary(
    @Param('businessId') businessId: string,
    @Query() query: ExpenseSummaryQueryDto,
  ) {
    const summary = await this.expenseService.getSummary(
      businessId,
      query.from ?? query.startDate,
      query.to ?? query.endDate,
    );
    return { summary };
  }

  /** The approval queue, oldest first, paged (BE-FIN-33). */
  @Get('pending')
  @ApiOkResponse({ type: ExpensePendingResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async getPending(
    @Param('businessId') businessId: string,
    @Query() query: ExpensePageQueryDto,
  ) {
    const pagination = clampPagination(query.limit, query.offset);
    return this.expenseService.findPending(businessId, pagination);
  }

  /** One expense; STAFF only their own (someone else's is a 404). */
  @Get(':id')
  @ApiOkResponse({ type: ExpenseResponseDto })
  async findById(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.findByIdOrFail(businessId, id);
    const own = ownRowsOnly(req, session);
    if (own !== undefined && expense.createdBy?.id !== own) {
      throw new NotFoundException(`Expense with ID ${id} not found`);
    }
    return { expense };
  }

  /** Edit a pending expense (whitelisted fields, conditional write). */
  @Patch(':id')
  @ApiOkResponse({ type: ExpenseMutationResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async update(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.update(
      businessId,
      id,
      dto,
      session.user.id,
      ctxOf(req),
      req?.businessUser?.role,
    );
    return { message: 'Expense updated', expense };
  }

  /** Stop or shorten a repeating expense, approved ones included (BE-FIN-13). */
  @Patch(':id/recurring')
  @ApiOkResponse({ type: ExpenseMutationResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async updateRecurrence(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseRecurrenceDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.updateRecurrence(
      businessId,
      id,
      dto,
      session.user.id,
      ctxOf(req),
    );
    return {
      message:
        dto.isRecurring === false
          ? 'Expense no longer repeats'
          : 'Repeat updated',
      expense,
    };
  }

  /** Approve a pending expense; never your own (403 EXPENSE_SELF_APPROVAL). */
  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: ApproveExpenseDto, required: false })
  @ApiOkResponse({ type: ExpenseMutationResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async approve(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: ApproveExpenseDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.approve(
      businessId,
      id,
      session.user.id,
      dto.notes,
      ctxOf(req),
      dto.expectedUpdatedAt,
      req?.businessUser?.role,
    );
    return { message: 'Expense approved', expense };
  }

  /** Reject a pending expense with a reason; never your own. */
  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ExpenseMutationResponseDto })
  @BusinessRoles(...EXPENSE_MANAGE_ROLES)
  async reject(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: RejectExpenseDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.reject(
      businessId,
      id,
      session.user.id,
      dto.reason,
      ctxOf(req),
      dto.expectedUpdatedAt,
      req?.businessUser?.role,
    );
    return { message: 'Expense rejected', expense };
  }

  @Post(':id/mark-paid')
  @HttpCode(HttpStatus.OK)
  @ApiBody({ type: MarkAsPaidDto, required: false })
  @ApiOkResponse({ type: ExpenseMutationResponseDto })
  @BusinessRoles(...EXPENSE_OWNER_ROLES)
  async markAsPaid(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Body() dto: MarkAsPaidDto,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    const expense = await this.expenseService.markAsPaid(
      businessId,
      id,
      session.user.id,
      dto.notes,
      ctxOf(req),
      dto.expectedUpdatedAt,
    );
    return { message: 'Expense marked as paid', expense };
  }

  /** Pending or rejected only (409 EXPENSE_NOT_DELETABLE otherwise, D8). */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ExpenseMessageResponseDto })
  @BusinessRoles(...EXPENSE_OWNER_ROLES)
  async delete(
    @Param('businessId') businessId: string,
    @Param('id') id: string,
    @Session() session: UserSession,
    @Req() req: AuditRequest,
  ) {
    await this.expenseService.delete(
      businessId,
      id,
      session.user.id,
      ctxOf(req),
    );
    return { message: 'Expense deleted' };
  }
}
