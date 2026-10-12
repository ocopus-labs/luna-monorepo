import { unwrap, type Schema } from '@ocopus/contract';
import type { ExpenseStatus } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Finance phase B: expenses (PRD 13 §5.3, finance-brief §5.3, §6). Every
 * figure is a server aggregate; dates are calendar dates (`YYYY-MM-DD`, D9).
 * Writes return the changed expense so the caller patches and invalidates
 * `expenseKeys`.
 */

export type ExpenseRow = Schema<'ExpenseRowDto'>;
export type ExpenseListResponse = Schema<'ExpenseListResponseDto'>;
export type ExpensePendingResponse = Schema<'ExpensePendingResponseDto'>;
export type ExpenseSummary = Schema<'ExpenseSummaryDto'>;
export type ExpenseStatusCounts = Schema<'ExpenseStatusCountsDto'>;
export type ExpenseCategory = Schema<'ExpenseCategoryRowDto'>;
export type CreateExpenseInput = Schema<'CreateExpenseDto'>;
export type UpdateExpenseInput = Schema<'UpdateExpenseDto'>;
export type CreateExpenseCategoryInput = Schema<'CreateExpenseCategoryDto'>;
export type UpdateExpenseCategoryInput = Schema<'UpdateExpenseCategoryDto'>;

export interface ExpenseListFilters {
  readonly from?: string;
  readonly to?: string;
  /** One status, or several (sent as a comma list). */
  readonly status?: ExpenseStatus | readonly ExpenseStatus[];
  readonly categoryId?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** Query keys under `biz:<id>:finance:expenses…`, released with the business. */
export const expenseKeys = {
  all: (businessId: string) => ['biz', businessId, 'finance', 'expenses'] as const,
  list: (businessId: string, filters: ExpenseListFilters) =>
    ['biz', businessId, 'finance', 'expenses', 'list', filters] as const,
  summary: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'finance', 'expenses', 'summary', from, to] as const,
  pending: (businessId: string, offset: number) =>
    ['biz', businessId, 'finance', 'expenses', 'pending', offset] as const,
  one: (businessId: string, id: string) =>
    ['biz', businessId, 'finance', 'expenses', 'one', id] as const,
  categories: (businessId: string, all: boolean) =>
    ['biz', businessId, 'finance', 'expenses', 'categories', all] as const,
} as const;

const biz = (businessId: string) => ({ businessId });
const statusParam = (s: ExpenseListFilters['status']) =>
  s === undefined ? undefined : Array.isArray(s) ? s.join(',') : (s as string);

export async function fetchExpenseList(
  client: PolicyClient,
  businessId: string,
  filters: ExpenseListFilters,
): Promise<ExpenseListResponse> {
  const status = statusParam(filters.status);
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/expenses', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.from ? { from: filters.from } : {}),
          ...(filters.to ? { to: filters.to } : {}),
          ...(status ? { status } : {}),
          ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
          limit: String(filters.limit ?? 20),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchExpenseSummary(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<ExpenseSummary> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/expenses/summary', {
      params: { path: biz(businessId), query: { from, to } },
    }),
  );
  return res.summary;
}

export async function fetchPendingExpenses(
  client: PolicyClient,
  businessId: string,
  offset = 0,
  limit = 50,
): Promise<ExpensePendingResponse> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/expenses/pending', {
      params: { path: biz(businessId), query: { limit: String(limit), offset: String(offset) } },
    }),
  );
}

export async function fetchExpense(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/expenses/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return res.expense;
}

export async function fetchExpenseCategories(
  client: PolicyClient,
  businessId: string,
  all = false,
): Promise<ExpenseCategory[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/expenses/categories', {
      params: { path: biz(businessId), query: all ? { all: 'true' } : {} },
    }),
  );
  return res.categories;
}

export async function createExpense(
  client: PolicyClient,
  businessId: string,
  body: CreateExpenseInput,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/expenses', {
      params: { path: biz(businessId) },
      body,
    }),
  );
  return res.expense;
}

export async function updateExpense(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: UpdateExpenseInput,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/expenses/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return res.expense;
}

/** Stop repeating (`isRecurring: false`) or move the repeat's end date. */
export async function updateExpenseRecurrence(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: Schema<'UpdateExpenseRecurrenceDto'>,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/expenses/{id}/recurring', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return res.expense;
}

export async function approveExpense(
  client: PolicyClient,
  businessId: string,
  id: string,
  expectedUpdatedAt?: string,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/expenses/{id}/approve', {
      params: { path: { businessId, id } },
      body: expectedUpdatedAt ? { expectedUpdatedAt } : {},
    }),
  );
  return res.expense;
}

export async function rejectExpense(
  client: PolicyClient,
  businessId: string,
  id: string,
  reason: string,
  expectedUpdatedAt?: string,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/expenses/{id}/reject', {
      params: { path: { businessId, id } },
      body: { reason, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) },
    }),
  );
  return res.expense;
}

export async function markExpensePaid(
  client: PolicyClient,
  businessId: string,
  id: string,
  expectedUpdatedAt?: string,
): Promise<ExpenseRow> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/expenses/{id}/mark-paid', {
      params: { path: { businessId, id } },
      body: expectedUpdatedAt ? { expectedUpdatedAt } : {},
    }),
  );
  return res.expense;
}

export async function deleteExpense(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/expenses/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}

export async function createExpenseCategory(
  client: PolicyClient,
  businessId: string,
  body: CreateExpenseCategoryInput,
): Promise<ExpenseCategory> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/expenses/categories', {
      params: { path: biz(businessId) },
      body,
    }),
  );
  return res.category;
}

export async function updateExpenseCategory(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: UpdateExpenseCategoryInput,
): Promise<ExpenseCategory> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/expenses/categories/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return res.category;
}

/** Hidden when expenses use it, deleted otherwise. */
export async function deleteExpenseCategory(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<'hidden' | 'deleted'> {
  const res = await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/expenses/categories/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return res.outcome;
}

/** Same-origin path of the expenses CSV (MANAGER+, ACCOUNTANT), for a download link. */
export function expensesExportPath(
  businessId: string,
  query: { from: string; to: string; status?: string; categoryId?: string },
): string {
  const q = new URLSearchParams({ from: query.from, to: query.to });
  if (query.status) q.set('status', query.status);
  if (query.categoryId) q.set('categoryId', query.categoryId);
  return `/api/v1/business/${encodeURIComponent(businessId)}/expenses/export?${q.toString()}`;
}
