import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * RX-31: receivables on account. Who owes what on account and its ageing
 * (Finance › Receivables), one customer's open bills, advances and statement,
 * customer receipts, credit terms, and the till's credit check. Every figure
 * is the server's; the screens never recompute a balance. Online only: a
 * receipt is never captured offline (`customer.receipt` is refused), and the
 * till hides "On account" while offline.
 */

export type Receivables = Schema<'ReceivablesResponseDto'>;
export type CustomerReceivable = Schema<'CustomerReceivableDto'>;
export type ReceivableAgeing = Schema<'ReceivableAgeingDto'>;
export type CustomerReceivableDetail = Schema<'CustomerReceivableDetailDto'>;
export type ReceivableOpenInvoice = Schema<'ReceivableOpenInvoiceDto'>;
export type ReceivableStatement = Schema<'ReceivableStatementDto'>;
export type CustomerReceipt = Schema<'CustomerReceiptDto'>;
export type CustomerReceiptList = Schema<'CustomerReceiptListResponseDto'>;
export type CustomerReceiptResult = Schema<'CustomerReceiptResponseDto'>;
export type CreateCustomerReceiptInput = Schema<'CreateCustomerReceiptDto'>;
export type ApplyCustomerReceiptInput = Schema<'ApplyCustomerReceiptDto'>;
export type CustomerCreditCheck = Schema<'CustomerCreditCheckDto'>;
export type UpdateCustomerCreditInput = Schema<'UpdateCustomerCreditDto'>;
export type CustomerCreditTerms = Schema<'CustomerCreditTermsDto'>;

export type ReceivableFilter = 'all' | 'owing' | 'overdue' | 'credit' | 'remind';

export interface ReceivableFilters {
  readonly q?: string;
  readonly filter?: ReceivableFilter;
  readonly limit?: number;
  readonly offset?: number;
}

/** RX-31b: Finance › Receivables › Receipts filters (all in the URL). */
export interface CustomerReceiptFilters {
  readonly customerId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly method?: Schema<'CustomerReceiptDto'>['method'];
  readonly status?: 'active' | 'voided';
  /** Only receipts with an advance left (never voided). */
  readonly advance?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export interface ReceivableRange {
  readonly from?: string;
  readonly to?: string;
}

export const receivableKeys = {
  /** Class C (money owed and paid): never persisted on a device. */
  all: (businessId: string) => ['biz', businessId, 'receivables'] as const,
  list: (businessId: string, filters: ReceivableFilters = {}) =>
    ['biz', businessId, 'receivables', 'list', filters] as const,
  customer: (businessId: string, customerId: string) =>
    ['biz', businessId, 'receivables', 'customer', customerId] as const,
  statement: (businessId: string, customerId: string, range: ReceivableRange = {}) =>
    ['biz', businessId, 'receivables', 'statement', customerId, range] as const,
  receipts: (businessId: string, filters: CustomerReceiptFilters = {}) =>
    ['biz', businessId, 'receivables', 'receipts', filters] as const,
  receipt: (businessId: string, receiptId: string) =>
    ['biz', businessId, 'receivables', 'receipt', receiptId] as const,
  creditCheck: (businessId: string, customerId: string, amount: string) =>
    ['biz', businessId, 'receivables', 'credit-check', customerId, amount] as const,
} as const;

export async function fetchReceivables(
  client: PolicyClient,
  businessId: string,
  filters: ReceivableFilters = {},
): Promise<Receivables> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables', {
      params: {
        path: { businessId },
        query: {
          ...(filters.q ? { q: filters.q } : {}),
          ...(filters.filter && filters.filter !== 'all' ? { filter: filters.filter } : {}),
          limit: filters.limit ?? 25,
          offset: filters.offset ?? 0,
        },
      },
    }),
  );
}

export async function fetchCustomerReceivable(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<CustomerReceivableDetail> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/customers/{customerId}', {
      params: { path: { businessId, customerId } },
    }),
  );
}

export async function fetchReceivableStatement(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  range: ReceivableRange = {},
): Promise<ReceivableStatement> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/customers/{customerId}/statement', {
      params: {
        path: { businessId, customerId },
        query: {
          ...(range.from ? { from: range.from } : {}),
          ...(range.to ? { to: range.to } : {}),
        },
      },
    }),
  );
}

/** QA ACC-5: the customer's statement as a PDF (name and GSTIN only). */
export async function fetchReceivableStatementPdf(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  range: ReceivableRange = {},
): Promise<Blob> {
  const result = await client.api.GET(
    '/api/v1/business/{businessId}/receivables/customers/{customerId}/statement/pdf',
    {
      params: {
        path: { businessId, customerId },
        query: {
          ...(range.from ? { from: range.from } : {}),
          ...(range.to ? { to: range.to } : {}),
        },
      },
      parseAs: 'blob',
    },
  );
  return (await unwrap(result as never)) as Blob;
}

/** QA ACC-5: email the statement PDF (the address on file, or `email`). */
export async function emailReceivableStatement(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  body: { email?: string; message?: string; from?: string; to?: string },
): Promise<{ message: string; sentTo: string }> {
  return unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/receivables/customers/{customerId}/statement/email',
      { params: { path: { businessId, customerId } }, body },
    ),
  );
}

/** RX-31b: receipts, newest first, filtered by customer, date, method and status. */
export async function fetchCustomerReceipts(
  client: PolicyClient,
  businessId: string,
  filters: CustomerReceiptFilters = {},
): Promise<CustomerReceiptList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/receipts', {
      params: {
        path: { businessId },
        query: {
          ...(filters.customerId ? { customerId: filters.customerId } : {}),
          ...(filters.from ? { from: filters.from } : {}),
          ...(filters.to ? { to: filters.to } : {}),
          ...(filters.method ? { method: filters.method } : {}),
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.advance ? { advance: '1' } : {}),
          limit: filters.limit ?? 25,
          offset: filters.offset ?? 0,
        },
      },
    }),
  );
}

/** RX-31b: one receipt with its allocations and, once voided, who, when and why. */
export async function fetchCustomerReceipt(
  client: PolicyClient,
  businessId: string,
  receiptId: string,
): Promise<CustomerReceipt> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/receivables/receipts/{receiptId}', {
      params: { path: { businessId, receiptId } },
    }),
  );
  return res.receipt;
}

/** RX-31b: one receipt as a PDF (customer name and GSTIN only). */
export async function fetchCustomerReceiptPdf(
  client: PolicyClient,
  businessId: string,
  receiptId: string,
): Promise<Blob> {
  const result = await client.api.GET(
    '/api/v1/business/{businessId}/receivables/receipts/{receiptId}/pdf',
    { params: { path: { businessId, receiptId } }, parseAs: 'blob' },
  );
  return (await unwrap(result as never)) as Blob;
}

/**
 * RX-31b: void a receipt entered by mistake (MANAGER+, reason required). Its
 * bills owe again, its advance goes, drawer cash leaves the same open session
 * and the books reverse it. A second void is a 409
 * `CUSTOMER_RECEIPT_ALREADY_VOIDED`.
 */
export async function voidCustomerReceipt(
  client: PolicyClient,
  businessId: string,
  receiptId: string,
  reason: string,
): Promise<CustomerReceiptResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/receivables/receipts/{receiptId}/void', {
      params: { path: { businessId, receiptId } },
      body: { reason },
    }),
  );
}

/** The till's check before offering "On account" (`available` is null for STAFF). */
export async function fetchCreditCheck(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  amount?: number,
): Promise<CustomerCreditCheck> {
  return unwrap(
    client.api.GET(
      '/api/v1/business/{businessId}/receivables/customers/{customerId}/credit-check',
      {
        params: {
          path: { businessId, customerId },
          query: amount === undefined ? {} : { amount },
        },
      },
    ),
  );
}

export async function updateCustomerCredit(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  body: UpdateCustomerCreditInput,
): Promise<CustomerCreditTerms> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/receivables/customers/{customerId}/credit', {
      params: { path: { businessId, customerId } },
      body,
    }),
  );
  return res.credit;
}

export async function createCustomerReceipt(
  client: PolicyClient,
  businessId: string,
  body: CreateCustomerReceiptInput,
): Promise<CustomerReceiptResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/receivables/receipts', {
      params: { path: { businessId } },
      body,
    }),
  );
}

export async function applyCustomerReceipt(
  client: PolicyClient,
  businessId: string,
  receiptId: string,
  body: ApplyCustomerReceiptInput,
): Promise<CustomerReceiptResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/receivables/receipts/{receiptId}/allocations', {
      params: { path: { businessId, receiptId } },
      body,
    }),
  );
}

/** An instant sale's "On account" tender (the server checks the limit under lock). */
export function onAccountTender(amount: number): Schema<'InstantSaleTenderDto'> {
  return { method: 'on_account', amount };
}

/**
 * Put what is due on an open bill on the customer's account (`POST
 * …/payments`, method `on_account`). The key is minted once per attempt and
 * resent unchanged on a retry, so a lost response never charges twice.
 */
export async function recordOnAccountPayment(
  client: PolicyClient,
  businessId: string,
  input: { orderId: string; amount: number; idempotencyKey: string },
) {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments', {
      params: { path: { businessId } },
      body: {
        orderId: input.orderId,
        amount: input.amount,
        method: 'on_account',
        idempotencyKey: input.idempotencyKey,
      },
    }),
  );
}

/**
 * After a receipt, a credit change or an on-account sale: every receivables
 * read of the business (list, customer, statement, receipts, credit checks).
 */
export function invalidateReceivables(queryClient: QueryClient, businessId: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: receivableKeys.all(businessId) });
}
