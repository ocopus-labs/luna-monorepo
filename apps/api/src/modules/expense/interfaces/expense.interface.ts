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

export interface ExpenseSummary {
  totalAmount: number;
  pendingAmount: number;
  approvedAmount: number;
  paidAmount: number;
  categoryBreakdown: Record<string, number>;
  monthlyTrend: { month: string; amount: number }[];
}
