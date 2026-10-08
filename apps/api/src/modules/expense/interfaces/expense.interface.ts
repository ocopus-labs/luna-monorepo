import {
  Expense as PrismaExpense,
  ExpenseCategory as PrismaExpenseCategory,
} from '@prisma/client';

export type Expense = PrismaExpense;
export type ExpenseCategory = PrismaExpenseCategory;

// Expense vocabularies live in @ocopus/domain. The expense payment methods are
// EXPENSE_PAYMENT_METHODS there, distinct from the order ones.
export {
  EXPENSE_STATUSES,
  RECURRING_FREQUENCIES,
  EXPENSE_PAYMENT_METHODS as PAYMENT_METHODS,
  type ExpenseStatus,
  type RecurringFrequency,
  type ExpensePaymentMethod as PaymentMethod,
} from '@ocopus/domain';

// The summary's wire shape is ExpenseSummaryDto (dto/expense-finance.dto.ts).
export type { ExpenseSummaryDto as ExpenseSummary } from '../dto/expense-finance.dto';
