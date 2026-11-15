import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  recordExportAudit,
  type FinanceExportAudit,
} from 'src/lib/common/utils/export-audit.util';
import { Prisma } from '@prisma/client';
import { canDecideExpense, FINANCE_EXPORT_MAX_ROWS } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { assertBooksOpen, touchAccounting } from 'src/lib/accounting';
import {
  CreateExpenseCategoryDto,
  UpdateExpenseCategoryDto,
  CreateExpenseDto,
  UpdateExpenseDto,
  UpdateExpenseRecurrenceDto,
  ExpenseRowDto,
  ExpenseListResponseDto,
  ExpensePendingResponseDto,
  ExpenseSummaryDto,
  ExpenseCategoryRowDto,
} from './dto';
import { EXPENSE_STATUSES } from './interfaces';
import { isDateKey } from 'src/lib/common/decorators/is-date-key.decorator';
import {
  approvalColumns,
  approvalContext,
  decideApproval,
  paidColumns,
  paidOnCreate,
} from './expense-approval';
import {
  businessFinanceContext,
  parseOptionalFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import {
  EXPENSE_INCLUDE,
  type ExpenseWithRefs,
  dateFromKey,
  dateKeyOf,
  foldExpenseSummary,
  foldStatusCounts,
  parseStatusList,
  toExpenseRow,
} from './expense-summary';

type AuditContext = { ipAddress?: string; userAgent?: string };
type Tx = Prisma.TransactionClient;

const ALL_STATUSES = Object.values(EXPENSE_STATUSES) as string[];

/** Expense date window on the stored calendar date (D9), both ends inclusive. */
function dateWindow(range: FinanceRange | null) {
  return range
    ? {
        expenseDate: {
          gte: dateFromKey(range.from),
          lte: dateFromKey(range.to),
        },
      }
    : {};
}

function statusChanged(status: string | undefined) {
  return new ConflictException({
    code: 'EXPENSE_STATUS_CHANGED',
    message:
      'This expense changed since you opened it. Reload it and try again.',
    details: { status: status ?? null },
  });
}

/** 400 for a key that isn't a real calendar date (`2026-02-31`), never a rolled date. */
function assertDateKey(value: string | null | undefined, field: string): void {
  if (value === null || value === undefined) return;
  if (!isDateKey(value)) {
    throw new BadRequestException(
      `${field} must be a real calendar date written YYYY-MM-DD`,
    );
  }
}

function recurringInvalid(message: string) {
  return new BadRequestException({
    code: 'EXPENSE_RECURRING_INVALID',
    message,
  });
}

/**
 * Expenses and their categories (PRD 13 §5.3, finance-brief phase B).
 *
 * - Dates are calendar dates (D9): `YYYY-MM-DD` in, `YYYY-MM-DD` out, ranges
 *   validated by `parseFinanceRange` (BE-FIN-05).
 * - Status transitions are conditional writes on the status (and `updatedAt`)
 *   that was read, so two approvers, or an edit racing an approval, can't
 *   both win (BE-FIN-12); the audit row is in the same transaction.
 * - Nobody approves their own expense (BE-FIN-11, D8); only pending or
 *   rejected expenses can be deleted (BE-FIN-14).
 * - Totals exclude rejected spend and are SQL aggregates (BE-FIN-08).
 * - Every query is scoped by `businessId`.
 */
@Injectable()
export class ExpenseService {
  private readonly logger = new Logger(ExpenseService.name);

  constructor(private prisma: PrismaService) {}

  // ============ CATEGORY METHODS ============

  private toCategoryRow(c: {
    id: string;
    name: string;
    description: string | null;
    color: string;
    icon: string | null;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
    _count?: { expenses: number };
  }): ExpenseCategoryRowDto {
    return {
      id: c.id,
      name: c.name,
      description: c.description ?? null,
      color: c.color,
      icon: c.icon ?? null,
      isActive: c.isActive,
      expenseCount: c._count?.expenses ?? 0,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  async createCategory(
    businessId: string,
    dto: CreateExpenseCategoryDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ExpenseCategoryRowDto> {
    return this.prisma.$transaction(async (tx) => {
      const category = await tx.expenseCategory.create({
        data: {
          businessId,
          name: dto.name.trim(),
          description: dto.description,
          color: dto.color,
          icon: dto.icon,
          isActive: true,
        },
      });
      await this.audit(
        tx,
        businessId,
        userId,
        'CREATE',
        'expense_category',
        category.id,
        { name: category.name },
        context,
      );
      return this.toCategoryRow(category);
    });
  }

  async findAllCategories(
    businessId: string,
    activeOnly: boolean = true,
  ): Promise<ExpenseCategoryRowDto[]> {
    const rows = await this.prisma.expenseCategory.findMany({
      where: {
        businessId,
        ...(activeOnly ? { isActive: true } : {}),
      },
      include: { _count: { select: { expenses: true } } },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    return rows.map((r) => this.toCategoryRow(r));
  }

  async findCategoryByIdOrFail(
    businessId: string,
    id: string,
  ): Promise<ExpenseCategoryRowDto> {
    const category = await this.prisma.expenseCategory.findFirst({
      where: { id, businessId },
      include: { _count: { select: { expenses: true } } },
    });
    if (!category) {
      throw new NotFoundException(`Expense category with ID ${id} not found`);
    }
    return this.toCategoryRow(category);
  }

  /** An active category of this business, or 404 / 400 EXPENSE_CATEGORY_INACTIVE. */
  private async assertUsableCategory(
    db: Tx | PrismaService,
    businessId: string,
    categoryId: string,
  ): Promise<void> {
    const category = await db.expenseCategory.findFirst({
      where: { id: categoryId, businessId },
      select: { isActive: true },
    });
    if (!category) {
      throw new NotFoundException(
        `Expense category with ID ${categoryId} not found`,
      );
    }
    if (!category.isActive) {
      throw new BadRequestException({
        code: 'EXPENSE_CATEGORY_INACTIVE',
        message: 'That category is hidden. Pick another one.',
      });
    }
  }

  async updateCategory(
    businessId: string,
    id: string,
    dto: UpdateExpenseCategoryDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ExpenseCategoryRowDto> {
    const data: Prisma.ExpenseCategoryUpdateManyMutationInput = {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.description !== undefined && { description: dto.description }),
      ...(dto.color !== undefined && { color: dto.color }),
      ...(dto.icon !== undefined && { icon: dto.icon }),
      ...(dto.isActive !== undefined && { isActive: dto.isActive }),
    };
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.expenseCategory.updateMany({
        where: { id, businessId },
        data,
      });
      if (count === 0) {
        throw new NotFoundException(`Expense category with ID ${id} not found`);
      }
      await this.audit(
        tx,
        businessId,
        userId,
        'UPDATE',
        'expense_category',
        id,
        { updatedFields: Object.keys(data) },
        context,
      );
      const row = await tx.expenseCategory.findFirstOrThrow({
        where: { id, businessId },
        include: { _count: { select: { expenses: true } } },
      });
      return this.toCategoryRow(row);
    });
  }

  /**
   * Delete a category: hidden (soft) when expenses use it, deleted otherwise.
   */
  async deleteCategory(
    businessId: string,
    id: string,
    userId: string,
    context?: AuditContext,
  ): Promise<{ outcome: 'hidden' | 'deleted' }> {
    return this.prisma.$transaction(async (tx) => {
      const category = await tx.expenseCategory.findFirst({
        where: { id, businessId },
        select: { id: true, name: true },
      });
      if (!category) {
        throw new NotFoundException(`Expense category with ID ${id} not found`);
      }
      const expenseCount = await tx.expense.count({
        where: { categoryId: id, businessId },
      });
      let outcome: 'hidden' | 'deleted';
      if (expenseCount > 0) {
        await tx.expenseCategory.updateMany({
          where: { id, businessId },
          data: { isActive: false },
        });
        outcome = 'hidden';
      } else {
        await tx.expenseCategory.deleteMany({ where: { id, businessId } });
        outcome = 'deleted';
      }
      await this.audit(
        tx,
        businessId,
        userId,
        'DELETE',
        'expense_category',
        id,
        { name: category.name, outcome, expenseCount },
        context,
      );
      return { outcome };
    });
  }

  // ============ EXPENSE METHODS ============

  /** Validate repeat settings against the expense date (BE-FIN-13). */
  private recurrenceFields(input: {
    isRecurring?: boolean;
    recurringFrequency?: string | null;
    recurringEndDate?: string | null;
    expenseDate: string;
  }): {
    isRecurring: boolean;
    recurringFrequency: string | null;
    recurringEndDate: Date | null;
  } {
    if (!input.isRecurring) {
      return {
        isRecurring: false,
        recurringFrequency: null,
        recurringEndDate: null,
      };
    }
    if (!input.recurringFrequency) {
      throw recurringInvalid('Choose how often this expense repeats.');
    }
    if (input.recurringEndDate && input.recurringEndDate < input.expenseDate) {
      throw recurringInvalid(
        'The repeat end date must be on or after the expense date.',
      );
    }
    return {
      isRecurring: true,
      recurringFrequency: input.recurringFrequency,
      recurringEndDate: input.recurringEndDate
        ? dateFromKey(input.recurringEndDate)
        : null,
    };
  }

  /**
   * Add an expense. Who approves it follows D8 (`decideApproval`): an owner's
   * is saved approved, a manager's waits for an owner, a staff member's for
   * any manager or owner. `actorRole` is the caller's business role (the
   * controller knows it); without it the membership is read.
   */
  async create(
    businessId: string,
    dto: CreateExpenseDto,
    userId: string,
    context?: AuditContext,
    actorRole?: string | null,
  ): Promise<ExpenseRowDto> {
    assertDateKey(dto.expenseDate, 'expenseDate');
    assertDateKey(dto.recurringEndDate, 'recurringEndDate');
    const { currency } = await businessFinanceContext(this.prisma, businessId);
    const recurrence = this.recurrenceFields({
      isRecurring: dto.isRecurring,
      recurringFrequency: dto.recurringFrequency,
      recurringEndDate: dto.recurringEndDate,
      expenseDate: dto.expenseDate,
    });

    return this.prisma.$transaction(async (tx) => {
      // RX-45: never into a closed month (409 PERIOD_CLOSED).
      await assertBooksOpen(tx, businessId, dto.expenseDate);
      await this.assertUsableCategory(tx, businessId, dto.categoryId);
      const who = await approvalContext(tx, businessId, userId, actorRole);
      const decision = decideApproval(who.role, who.otherApprovers);
      // CQ-30: "already paid" only where mark-paid itself is allowed.
      const paid = dto.paid === true;
      if (paid) paidOnCreate(who.role, decision, dto.paymentMethod);
      const now = new Date();
      const expense = await tx.expense.create({
        data: {
          ...this.newExpenseData(businessId, dto, currency),
          ...recurrence,
          ...approvalColumns(decision, userId, now),
          ...(paid ? paidColumns(userId, now) : {}),
          createdBy: userId,
        },
        include: EXPENSE_INCLUDE,
      });
      // RX-28: the books re-project it (an auto-approved one posts now).
      await touchAccounting(tx, {
        businessId,
        docType: 'expense',
        docIds: [expense.id],
      });

      await this.audit(
        tx,
        businessId,
        userId,
        'CREATE',
        'expense',
        expense.id,
        {
          title: expense.title,
          amount: expense.amount.toFixed(2),
          currency,
          expenseDate: dto.expenseDate,
          categoryId: expense.categoryId,
          isRecurring: expense.isRecurring,
          status: expense.status,
          pendingApprover: expense.pendingApprover,
          autoApproved: decision.autoApproved,
        },
        context,
      );
      if (paid)
        await this.auditPaid(tx, expense, { businessId, userId, context });

      return toExpenseRow(expense);
    });
  }

  private async listWhere(
    businessId: string,
    options: {
      categoryId?: string;
      from?: string;
      to?: string;
      createdBy?: string;
    },
  ): Promise<{
    where: Prisma.ExpenseWhereInput;
    currency: string;
    range: FinanceRange | null;
  }> {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const range = parseOptionalFinanceRange(options.from, options.to, timeZone);
    const where: Prisma.ExpenseWhereInput = {
      businessId,
      ...(options.categoryId && { categoryId: options.categoryId }),
      ...(options.createdBy !== undefined && { createdBy: options.createdBy }),
      ...dateWindow(range),
    };
    return { where, currency, range };
  }

  /**
   * One page of expenses, newest date first, with per-status counts for the
   * same filters (the tabs). `status` is one status or a comma list.
   */
  async findAll(
    businessId: string,
    options: {
      categoryId?: string;
      status?: string;
      from?: string;
      to?: string;
      createdBy?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<ExpenseListResponseDto> {
    const { where, currency } = await this.listWhere(businessId, options);
    const statuses = parseStatusList(options.status).filter((s) =>
      ALL_STATUSES.includes(s),
    );
    const listWhere: Prisma.ExpenseWhereInput = {
      ...where,
      ...(statuses.length && { status: { in: statuses } }),
    };

    const [rows, total, groups] = await Promise.all([
      this.prisma.expense.findMany({
        where: listWhere,
        include: EXPENSE_INCLUDE,
        orderBy: [
          { expenseDate: 'desc' },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        ...(options.limit !== undefined && { take: options.limit }),
        ...(options.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.expense.count({ where: listWhere }),
      this.prisma.expense.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
    ]);

    return {
      expenses: rows.map(toExpenseRow),
      total,
      counts: foldStatusCounts(
        groups.map((g) => ({ status: g.status, count: g._count._all })),
      ),
      currency,
      scope: options.createdBy !== undefined ? 'own' : 'all',
    };
  }

  /** The approval queue, oldest first (BE-FIN-33). */
  async findPending(
    businessId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<ExpensePendingResponseDto> {
    const { currency } = await businessFinanceContext(this.prisma, businessId);
    const where: Prisma.ExpenseWhereInput = {
      businessId,
      status: EXPENSE_STATUSES.PENDING,
    };
    const [rows, total] = await Promise.all([
      this.prisma.expense.findMany({
        where,
        include: EXPENSE_INCLUDE,
        orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        ...(options.limit !== undefined && { take: options.limit }),
        ...(options.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.expense.count({ where }),
    ]);
    return { expenses: rows.map(toExpenseRow), total, currency };
  }

  private async findRow(
    db: Tx | PrismaService,
    businessId: string,
    id: string,
  ): Promise<ExpenseWithRefs | null> {
    return db.expense.findFirst({
      where: { id, businessId },
      include: EXPENSE_INCLUDE,
    });
  }

  private async findRowOrFail(
    db: Tx | PrismaService,
    businessId: string,
    id: string,
  ): Promise<ExpenseWithRefs> {
    const row = await this.findRow(db, businessId, id);
    if (!row) throw new NotFoundException(`Expense with ID ${id} not found`);
    return row;
  }

  async findByIdOrFail(businessId: string, id: string): Promise<ExpenseRowDto> {
    return toExpenseRow(await this.findRowOrFail(this.prisma, businessId, id));
  }

  /** 409 when the client's `expectedUpdatedAt` is stale. */
  private assertExpectedVersion(
    row: { updatedAt: Date; status: string },
    expectedUpdatedAt?: string,
  ): void {
    if (!expectedUpdatedAt) return;
    const expected = Date.parse(expectedUpdatedAt);
    if (!Number.isFinite(expected) || expected !== row.updatedAt.getTime()) {
      throw statusChanged(row.status);
    }
  }

  /**
   * Write `data` only if the row still has the status and version that were
   * read; otherwise 409 EXPENSE_STATUS_CHANGED with the row unchanged.
   */
  private async conditionalUpdate(
    tx: Tx,
    businessId: string,
    row: { id: string; status: string; updatedAt: Date },
    data: Prisma.ExpenseUncheckedUpdateManyInput,
  ): Promise<ExpenseWithRefs> {
    const { count } = await tx.expense.updateMany({
      where: {
        id: row.id,
        businessId,
        status: row.status,
        updatedAt: row.updatedAt,
      },
      data,
    });
    if (count === 0) {
      const now = await tx.expense.findFirst({
        where: { id: row.id, businessId },
        select: { status: true },
      });
      if (!now)
        throw new NotFoundException(`Expense with ID ${row.id} not found`);
      throw statusChanged(now.status);
    }
    // RX-28: an edit, approval, rejection or payment can move the books.
    await touchAccounting(tx, {
      businessId,
      docType: 'expense',
      docIds: [row.id],
    });
    return this.findRowOrFail(tx, businessId, row.id);
  }

  /**
   * Edit a pending or approved expense (BE-FIN-12, -13): an explicit field
   * whitelist, the repeat validated against the (possibly new) date, a
   * conditional write. The edit re-runs D8 for the editor: an owner's edit
   * keeps it approved (or approves it); a manager's sends it back to pending
   * for an owner. Paid and rejected expenses can't be edited.
   */
  async update(
    businessId: string,
    id: string,
    dto: UpdateExpenseDto,
    userId: string,
    context?: AuditContext,
    actorRole?: string | null,
  ): Promise<ExpenseRowDto> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.findRowOrFail(tx, businessId, id);
      if (
        existing.status !== EXPENSE_STATUSES.PENDING &&
        existing.status !== EXPENSE_STATUSES.APPROVED
      ) {
        throw new ConflictException({
          code: 'EXPENSE_STATUS_CHANGED',
          message: 'Only pending or approved expenses can be edited.',
          details: { status: existing.status },
        });
      }
      this.assertExpectedVersion(existing, dto.expectedUpdatedAt);
      if (dto.categoryId && dto.categoryId !== existing.categoryId) {
        await this.assertUsableCategory(tx, businessId, dto.categoryId);
      }

      assertDateKey(dto.expenseDate, 'expenseDate');
      assertDateKey(dto.recurringEndDate, 'recurringEndDate');
      const expenseDate = dto.expenseDate ?? dateKeyOf(existing.expenseDate);
      // RX-45: an expense in a closed month stays as it is, and none moves
      // into one (409 PERIOD_CLOSED).
      await assertBooksOpen(
        tx,
        businessId,
        dateKeyOf(existing.expenseDate),
        dto.expenseDate,
      );
      // A generated copy can't move onto a date another copy of the same
      // template already holds (unique per template and date).
      if (
        existing.recurringSourceId &&
        dto.expenseDate &&
        dto.expenseDate !== dateKeyOf(existing.expenseDate)
      ) {
        const clash = await tx.expense.findFirst({
          where: {
            businessId,
            recurringSourceId: existing.recurringSourceId,
            expenseDate: dateFromKey(dto.expenseDate),
            id: { not: existing.id },
          },
          select: { id: true },
        });
        if (clash) {
          throw recurringInvalid(
            'Another copy of this repeating expense is already on that date.',
          );
        }
      }
      const touchesRecurrence =
        dto.isRecurring !== undefined ||
        dto.recurringFrequency !== undefined ||
        dto.recurringEndDate !== undefined ||
        dto.expenseDate !== undefined;
      const recurrence = touchesRecurrence
        ? this.recurrenceFields({
            isRecurring: dto.isRecurring ?? existing.isRecurring,
            recurringFrequency:
              dto.recurringFrequency ?? existing.recurringFrequency,
            recurringEndDate:
              dto.recurringEndDate ?? dateKeyOf(existing.recurringEndDate),
            expenseDate,
          })
        : {};

      const data: Prisma.ExpenseUncheckedUpdateManyInput = {
        ...(dto.categoryId !== undefined && { categoryId: dto.categoryId }),
        ...(dto.title !== undefined && { title: dto.title.trim() }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.amount !== undefined && {
          amount: new Prisma.Decimal(dto.amount).toDecimalPlaces(2),
        }),
        ...(dto.expenseDate !== undefined && {
          expenseDate: dateFromKey(dto.expenseDate),
        }),
        ...(dto.paymentMethod !== undefined && {
          paymentMethod: dto.paymentMethod,
        }),
        ...(dto.vendorName !== undefined && { vendorName: dto.vendorName }),
        ...(dto.vendorContact !== undefined && {
          vendorContact: dto.vendorContact,
        }),
        ...(dto.receiptUrl !== undefined && { receiptUrl: dto.receiptUrl }),
        ...(dto.receiptNumber !== undefined && {
          receiptNumber: dto.receiptNumber,
        }),
        ...(dto.taxAmount !== undefined && {
          taxAmount: new Prisma.Decimal(dto.taxAmount).toDecimalPlaces(2),
        }),
        ...(dto.taxPercentage !== undefined && {
          taxPercentage: dto.taxPercentage,
        }),
        ...(dto.tags !== undefined && { tags: dto.tags }),
        ...(dto.notes !== undefined && { notes: dto.notes }),
        ...recurrence,
      };
      const who = await approvalContext(tx, businessId, userId, actorRole);
      const decision = decideApproval(who.role, who.otherApprovers);
      Object.assign(data, approvalColumns(decision, userId, new Date()));

      const updated = await this.conditionalUpdate(
        tx,
        businessId,
        existing,
        data,
      );
      await this.audit(
        tx,
        businessId,
        userId,
        'UPDATE',
        'expense',
        id,
        {
          updatedFields: Object.keys(data),
          before: {
            amount: existing.amount.toFixed(2),
            expenseDate: dateKeyOf(existing.expenseDate),
            categoryId: existing.categoryId,
          },
          after: {
            amount: updated.amount.toFixed(2),
            expenseDate: dateKeyOf(updated.expenseDate),
            categoryId: updated.categoryId,
          },
          statusBefore: existing.status,
          status: updated.status,
          pendingApprover: updated.pendingApprover,
          autoApproved: decision.autoApproved,
        },
        context,
      );
      return toExpenseRow(updated);
    });
  }

  /**
   * Stop or shorten a repeating expense (BE-FIN-13, FIN-FR-35): any repeating
   * template that isn't rejected, approved ones included. Past copies stay.
   */
  async updateRecurrence(
    businessId: string,
    id: string,
    dto: UpdateExpenseRecurrenceDto,
    userId: string,
    context?: AuditContext,
  ): Promise<ExpenseRowDto> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.findRowOrFail(tx, businessId, id);
      if (!existing.isRecurring) {
        throw recurringInvalid('This expense does not repeat.');
      }
      if (existing.status === EXPENSE_STATUSES.REJECTED) {
        throw recurringInvalid('A rejected expense does not repeat.');
      }
      if (dto.isRecurring === true && dto.recurringEndDate === undefined) {
        // Nothing to change: it already repeats.
        return toExpenseRow(existing);
      }
      const expenseDate = dateKeyOf(existing.expenseDate);
      if (dto.recurringEndDate && dto.recurringEndDate < expenseDate) {
        throw recurringInvalid(
          'The repeat end date must be on or after the expense date.',
        );
      }
      const data: Prisma.ExpenseUncheckedUpdateManyInput = {
        ...(dto.isRecurring === false && { isRecurring: false }),
        ...(dto.recurringEndDate !== undefined && {
          recurringEndDate: dto.recurringEndDate
            ? dateFromKey(dto.recurringEndDate)
            : null,
        }),
      };
      const { count } = await tx.expense.updateMany({
        where: {
          id,
          businessId,
          isRecurring: true,
          status: { not: EXPENSE_STATUSES.REJECTED },
        },
        data,
      });
      if (count === 0) throw statusChanged(existing.status);
      await this.audit(
        tx,
        businessId,
        userId,
        dto.isRecurring === false ? 'STOP_RECURRING' : 'UPDATE_RECURRING',
        'expense',
        id,
        {
          title: existing.title,
          recurringFrequency: existing.recurringFrequency,
          recurringEndDate:
            dto.recurringEndDate ?? dateKeyOf(existing.recurringEndDate),
          stopped: dto.isRecurring === false,
        },
        context,
      );
      return toExpenseRow(await this.findRowOrFail(tx, businessId, id));
    });
  }

  /**
   * D8 / BE-FIN-11: who may decide on a pending expense. A manager's waits
   * for an owner (403 EXPENSE_APPROVER_REQUIRED for anyone else), and nobody
   * decides on an expense they added or edited (403 EXPENSE_SELF_APPROVAL).
   * Owners never meet the second rule for their own: those are saved
   * approved.
   */
  private async assertMayDecide(
    tx: Tx,
    businessId: string,
    expense: { id: string; createdBy: string; pendingApprover: string | null },
    userId: string,
    actorRole?: string | null,
  ): Promise<void> {
    const approver =
      expense.pendingApprover === 'owner' ? 'owner' : 'manager_or_owner';
    const role =
      actorRole ??
      (
        await tx.businessUser.findFirst({
          where: { businessId, userId, status: 'active' },
          select: { role: true },
        })
      )?.role;
    if (role && !canDecideExpense(role, approver)) {
      throw new ForbiddenException({
        code: 'EXPENSE_APPROVER_REQUIRED',
        message: 'An owner needs to approve or reject a manager’s expense.',
        details: { pendingApprover: approver },
      });
    }
    // An author is whoever added it or edited it since: otherwise a manager
    // could raise a colleague's amount and approve it themselves.
    let author = expense.createdBy === userId;
    if (!author) {
      const edit = await tx.auditLog.findFirst({
        where: {
          businessId,
          resource: 'expense',
          resourceId: expense.id,
          action: 'UPDATE',
          userId,
        },
        select: { id: true },
      });
      author = !!edit;
    }
    if (!author) return;
    throw new ForbiddenException({
      code: 'EXPENSE_SELF_APPROVAL',
      message:
        'Someone else needs to approve or reject expenses you added or edited.',
    });
  }

  async approve(
    businessId: string,
    id: string,
    userId: string,
    notes?: string,
    context?: AuditContext,
    expectedUpdatedAt?: string,
    actorRole?: string | null,
  ): Promise<ExpenseRowDto> {
    return this.prisma.$transaction(async (tx) => {
      const expense = await this.findRowOrFail(tx, businessId, id);
      if (expense.status !== EXPENSE_STATUSES.PENDING)
        throw statusChanged(expense.status);
      this.assertExpectedVersion(expense, expectedUpdatedAt);
      await this.assertMayDecide(tx, businessId, expense, userId, actorRole);

      const updated = await this.conditionalUpdate(tx, businessId, expense, {
        pendingApprover: null,
        status: EXPENSE_STATUSES.APPROVED,
        approvedBy: userId,
        approvedAt: new Date(),
        ...(notes ? { notes } : {}),
      });
      await this.audit(
        tx,
        businessId,
        userId,
        'APPROVE',
        'expense',
        id,
        {
          title: expense.title,
          amount: expense.amount.toFixed(2),
        },
        context,
      );
      return toExpenseRow(updated);
    });
  }

  async reject(
    businessId: string,
    id: string,
    userId: string,
    reason: string,
    context?: AuditContext,
    expectedUpdatedAt?: string,
    actorRole?: string | null,
  ): Promise<ExpenseRowDto> {
    const trimmed = reason?.trim();
    if (!trimmed) throw new BadRequestException('Give a reason for rejecting.');
    return this.prisma.$transaction(async (tx) => {
      const expense = await this.findRowOrFail(tx, businessId, id);
      if (expense.status !== EXPENSE_STATUSES.PENDING)
        throw statusChanged(expense.status);
      this.assertExpectedVersion(expense, expectedUpdatedAt);
      await this.assertMayDecide(tx, businessId, expense, userId, actorRole);

      const updated = await this.conditionalUpdate(tx, businessId, expense, {
        pendingApprover: null,
        status: EXPENSE_STATUSES.REJECTED,
        approvedBy: userId,
        approvedAt: new Date(),
        rejectionReason: trimmed,
      });
      await this.audit(
        tx,
        businessId,
        userId,
        'REJECT',
        'expense',
        id,
        {
          title: expense.title,
          amount: expense.amount.toFixed(2),
          reason: trimmed,
        },
        context,
      );
      return toExpenseRow(updated);
    });
  }

  async markAsPaid(
    businessId: string,
    id: string,
    userId: string,
    notes?: string,
    context?: AuditContext,
    expectedUpdatedAt?: string,
  ): Promise<ExpenseRowDto> {
    return this.prisma.$transaction(async (tx) => {
      const expense = await this.findRowOrFail(tx, businessId, id);
      if (expense.status !== EXPENSE_STATUSES.APPROVED) {
        throw new ConflictException({
          code: 'EXPENSE_STATUS_CHANGED',
          message: 'Only approved expenses can be marked as paid.',
          details: { status: expense.status },
        });
      }
      this.assertExpectedVersion(expense, expectedUpdatedAt);
      // No `assertBooksOpen` on purpose (RX-45, F-1): the payment is dated
      // today, which is never in a closed month, and the projector books the
      // payable → paid change on the first open day. Supplier payments and
      // receipts are likewise checked on their payment date, not the bill's.

      const updated = await this.conditionalUpdate(tx, businessId, expense, {
        ...paidColumns(userId, new Date()),
        ...(notes ? { notes } : {}),
      });
      await this.auditPaid(tx, expense, { businessId, userId, context });
      return toExpenseRow(updated);
    });
  }

  /**
   * Delete a pending or rejected expense (BE-FIN-14, D8). Approved and paid
   * expenses are in the books: 409 EXPENSE_NOT_DELETABLE. The audit row keeps
   * the full before-values.
   */
  async delete(
    businessId: string,
    id: string,
    userId: string,
    context?: AuditContext,
  ): Promise<void> {
    const deletable: string[] = [
      EXPENSE_STATUSES.PENDING,
      EXPENSE_STATUSES.REJECTED,
    ];
    await this.prisma.$transaction(async (tx) => {
      const expense = await this.findRowOrFail(tx, businessId, id);
      const notDeletable = (status: string) =>
        new ConflictException({
          code: 'EXPENSE_NOT_DELETABLE',
          message:
            'Approved and paid expenses are in the books and can’t be deleted.',
          details: { status },
        });
      if (!deletable.includes(expense.status))
        throw notDeletable(expense.status);

      const { count } = await tx.expense.deleteMany({
        where: { id, businessId, status: { in: deletable } },
      });
      if (count === 0) {
        const now = await tx.expense.findFirst({
          where: { id, businessId },
          select: { status: true },
        });
        if (!now)
          throw new NotFoundException(`Expense with ID ${id} not found`);
        throw notDeletable(now.status);
      }

      await this.audit(
        tx,
        businessId,
        userId,
        'DELETE',
        'expense',
        id,
        {
          before: {
            title: expense.title,
            amount: expense.amount.toFixed(2),
            currency: expense.currency,
            expenseDate: dateKeyOf(expense.expenseDate),
            categoryId: expense.categoryId,
            categoryName: expense.category?.name ?? null,
            status: expense.status,
            paymentMethod: expense.paymentMethod,
            vendorName: expense.vendorName,
            receiptNumber: expense.receiptNumber,
            createdBy: expense.createdBy,
            isRecurring: expense.isRecurring,
            recurringSourceId: expense.recurringSourceId,
            rejectionReason: expense.rejectionReason,
          },
        },
        context,
      );
    });

    this.logger.log(`Expense ${id} deleted from restaurant ${businessId}`);
  }

  /**
   * Totals for a range (BE-FIN-08): SQL aggregates in the business currency,
   * rejected spend apart. No range = all time.
   */
  async getSummary(
    businessId: string,
    from?: string,
    to?: string,
  ): Promise<ExpenseSummaryDto> {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const range = parseOptionalFinanceRange(from, to, timeZone);
    const where: Prisma.ExpenseWhereInput = {
      businessId,
      currency,
      ...dateWindow(range),
    };
    const counted: Prisma.ExpenseWhereInput = {
      ...where,
      status: { not: EXPENSE_STATUSES.REJECTED },
    };

    const [byStatus, byCategory, byDay] = await Promise.all([
      this.prisma.expense.groupBy({
        by: ['status'],
        where,
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.expense.groupBy({
        by: ['categoryId'],
        where: counted,
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.expense.groupBy({
        by: ['expenseDate', 'status'],
        where: counted,
        _sum: { amount: true },
      }),
    ]);

    const categoryIds = byCategory.map((c) => c.categoryId);
    const categories = categoryIds.length
      ? await this.prisma.expenseCategory.findMany({
          where: { businessId, id: { in: categoryIds } },
          select: { id: true, name: true, color: true },
        })
      : [];

    return foldExpenseSummary({
      from: range?.from ?? null,
      to: range?.to ?? null,
      currency,
      asOf: new Date().toISOString(),
      byStatus: byStatus.map((g) => ({
        status: g.status,
        amount: g._sum.amount,
        count: g._count._all,
      })),
      byCategory: byCategory.map((g) => ({
        categoryId: g.categoryId,
        amount: g._sum.amount,
        count: g._count._all,
      })),
      byDay: byDay.map((g) => ({
        expenseDate: g.expenseDate,
        status: g.status,
        amount: g._sum.amount,
      })),
      categories: new Map(categories.map((c) => [c.id, c])),
    });
  }

  /** One audit row for a finance export (BE-FIN-30). */
  recordExport(e: FinanceExportAudit): Promise<void> {
    return recordExportAudit(this.prisma, e);
  }

  /**
   * Every expense matching the filters for a CSV (BE-FIN-16): paged reads,
   * 413 EXPORT_TOO_LARGE past the row limit, never a silent cap.
   */
  async exportExpenses(
    businessId: string,
    options: {
      categoryId?: string;
      status?: string;
      from?: string;
      to?: string;
    },
  ): Promise<{
    rows: ExpenseRowDto[];
    range: FinanceRange | null;
    timeZone: string;
  }> {
    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const { where, range } = await this.listWhere(businessId, options);
    const statuses = parseStatusList(options.status).filter((s) =>
      ALL_STATUSES.includes(s),
    );
    const exportWhere: Prisma.ExpenseWhereInput = {
      ...where,
      ...(statuses.length && { status: { in: statuses } }),
    };
    const rowCount = await this.prisma.expense.count({ where: exportWhere });
    if (rowCount > FINANCE_EXPORT_MAX_ROWS) {
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `This export has ${rowCount} expenses, more than the ${FINANCE_EXPORT_MAX_ROWS} one file can hold. Narrow the range.`,
        details: { limit: FINANCE_EXPORT_MAX_ROWS, rows: rowCount },
      });
    }

    const rows: ExpenseRowDto[] = [];
    const PAGE = 1000;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.expense.findMany({
        where: exportWhere,
        include: EXPENSE_INCLUDE,
        orderBy: [{ expenseDate: 'asc' }, { id: 'asc' }],
        take: PAGE,
        ...(cursor && { skip: 1, cursor: { id: cursor } }),
      });
      for (const e of page) rows.push(toExpenseRow(e));
      if (page.length < PAGE) break;
      cursor = page[page.length - 1].id;
    }
    return { rows, range, timeZone };
  }

  /** The columns a new expense takes from its form (BE-FIN-32: business currency). */
  private newExpenseData(
    businessId: string,
    dto: CreateExpenseDto,
    currency: string,
  ): Omit<Prisma.ExpenseUncheckedCreateInput, 'createdBy'> {
    return {
      businessId,
      categoryId: dto.categoryId,
      title: dto.title.trim(),
      description: dto.description,
      amount: new Prisma.Decimal(dto.amount).toDecimalPlaces(2),
      currency,
      expenseDate: dateFromKey(dto.expenseDate),
      paymentMethod: dto.paymentMethod,
      vendorName: dto.vendorName,
      vendorContact: dto.vendorContact,
      receiptUrl: dto.receiptUrl,
      receiptNumber: dto.receiptNumber,
      taxAmount:
        dto.taxAmount === undefined
          ? undefined
          : new Prisma.Decimal(dto.taxAmount).toDecimalPlaces(2),
      taxPercentage: dto.taxPercentage,
      tags: dto.tags || [],
      notes: dto.notes,
    };
  }

  /**
   * The audit row of a payment, shared by mark-paid and an expense added as
   * already paid (CQ-30). The books follow from the row's status through the
   * caller's `touchAccounting` re-arm (RX-28), the same in both paths.
   */
  private auditPaid(
    tx: Tx,
    expense: { id: string; title: string; amount: Prisma.Decimal },
    by: { businessId: string; userId: string; context?: AuditContext },
  ): Promise<void> {
    const { businessId, userId, context } = by;
    return this.audit(
      tx,
      businessId,
      userId,
      'MARK_PAID',
      'expense',
      expense.id,
      { title: expense.title, amount: expense.amount.toFixed(2) },
      context,
    );
  }

  private async audit(
    tx: Tx,
    businessId: string,
    userId: string,
    action: string,
    resource: string,
    resourceId: string,
    details: Record<string, unknown>,
    context?: AuditContext,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        businessId,
        userId,
        action,
        resource,
        resourceId,
        details: details as Prisma.InputJsonObject,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
  }
}
