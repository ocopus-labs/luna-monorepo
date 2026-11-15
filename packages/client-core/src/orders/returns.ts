import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * ORD-4 line returns (`/business/:businessId/returns`, MANAGER+). The client
 * names lines and quantities; the server prices them from the bill and
 * refunds that over the bill's payments, one GST credit note per payment.
 * Online only: never captured into the offline outbox (the sync path answers
 * `OFFLINE_RETURN_NOT_ALLOWED`). The return sheet in the web app is a
 * follow-up; these are the calls it will make.
 */

export type ReturnableOrder = Schema<'ReturnableOrderResponseDto'>;
export type SalesReturn = Schema<'SalesReturnDto'>;
export type CreateReturnResult = Schema<'CreateReturnResponseDto'>;
export type ReturnRefundMethod = NonNullable<Schema<'CreateReturnDto'>['refundMethod']>;
/** ORD-5: a return credit (the exchange return's id is the credit id). */
export type ReturnCredit = Schema<'ReturnCreditResponseDto'>;
/** The server's value for lines about to be returned (the return sheet's preview). */
export type ReturnQuote = Schema<'ReturnQuoteResponseDto'>;
/** CQ-14: a bill a return can start from (per-bill figures only). */
export type ReturnBill = Schema<'ReturnBillDto'>;
export type FindReturnBillsResult = Schema<'FindReturnBillsResponseDto'>;
/** CQ-14: an exchange credit the attached customer holds. */
export type CustomerReturnCredit = Schema<'CustomerReturnCreditDto'>;
/** CQ-14: up to 20 of them, soonest to expire first; `hasMore` = scan the slip for the rest. */
export type CustomerReturnCredits = Schema<'CustomerReturnCreditsResponseDto'>;
/** CQ-14: what to find a bill by (at least one of phone, customer, barcode). */
export type FindReturnBillsInput = Schema<'FindReturnBillsQueryDto'>;
/** How a return was settled: money back, return credit, or both. */
export type ReturnSettlement = 'refund' | 'exchange_credit' | 'mixed' | 'store_credit';

export interface ReturnLineInput {
  readonly orderLineId: string;
  readonly qty: number;
  /** "Back to stock"; off for damaged goods. */
  readonly restock?: boolean;
}

export interface CreateReturnInput {
  readonly orderId: string;
  readonly lines: readonly ReturnLineInput[];
  readonly refundMethod?: ReturnRefundMethod;
  readonly reason?: string;
  /** A UUID minted once per return and resent on every retry. */
  readonly idempotencyKey: string;
}

export const returnsKeys = {
  all: (businessId: string) => ['biz', businessId, 'returns'] as const,
  returnable: (businessId: string, orderId: string) =>
    ['biz', businessId, 'returns', 'returnable', orderId] as const,
  list: (businessId: string, orderId?: string, settlement?: ReturnSettlement | null) =>
    ['biz', businessId, 'returns', 'list', orderId ?? null, settlement ?? null] as const,
  detail: (businessId: string, returnId: string) =>
    ['biz', businessId, 'returns', 'detail', returnId] as const,
  credit: (businessId: string, creditId: string) =>
    ['biz', businessId, 'returns', 'credit', creditId] as const,
  /** CQ-14: the attached customer's open exchange credits (pay screen). */
  customerCredits: (businessId: string, customerId: string) =>
    ['biz', businessId, 'returns', 'customer-credits', customerId] as const,
};

/**
 * CQ-14 (V-5): the bills a return can start from, by the customer's phone
 * (the server matches its blind index; a POST so the number never lands in
 * a URL), a customer id or an item's barcode. Newest first, the last 90
 * days unless `from`/`to` say otherwise.
 */
export async function findReturnBills(
  client: PolicyClient,
  businessId: string,
  input: FindReturnBillsInput,
): Promise<FindReturnBillsResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/returns/find', {
      params: { path: { businessId } },
      body: input,
    }),
  );
}

/** CQ-14 (V-4): the exchange credits a customer holds (balance left, not expired), soonest to expire first. */
export async function fetchCustomerReturnCredits(
  client: PolicyClient,
  businessId: string,
  query: { customerId: string },
): Promise<CustomerReturnCredits> {
  const res = await client.api.GET('/api/v1/business/{businessId}/returns/credits', {
    params: { path: { businessId }, query },
  });
  return unwrap(res);
}

/** `GET …/orders/by-invoice?number=`: the bill a printed invoice number names. */
export async function fetchOrderIdByInvoice(
  client: PolicyClient,
  businessId: string,
  invoiceNumber: string,
): Promise<string> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/orders/by-invoice', {
      params: { path: { businessId }, query: { number: invoiceNumber.trim() } },
    }),
  );
  return (res as { order: { id: string } }).order.id;
}

/** What a bill can still return, valued by the server. */
export async function fetchReturnable(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<ReturnableOrder> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/returns/returnable/{orderId}', {
      params: { path: { businessId, orderId } },
    }),
  );
}

/** Recent returns, newest first (at most `limit`, server cap 100). */
export async function fetchReturns(
  client: PolicyClient,
  businessId: string,
  orderId?: string,
  filters: { readonly settlement?: ReturnSettlement | null; readonly limit?: number } = {},
): Promise<SalesReturn[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/returns', {
      params: {
        path: { businessId },
        query: {
          ...(orderId ? { orderId } : {}),
          ...(filters.settlement ? { settlement: filters.settlement } : {}),
          ...(filters.limit ? { limit: filters.limit } : {}),
        },
      },
    }),
  );
  return res.returns;
}

/** One return with its lines and credit notes. */
export async function fetchReturn(
  client: PolicyClient,
  businessId: string,
  returnId: string,
): Promise<SalesReturn> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/returns/{returnId}', {
      params: { path: { businessId, returnId } },
    }),
  );
}

/**
 * `POST …/returns/quote`: what these lines are worth if returned now, priced
 * by the server exactly as the return will be. Nothing is written; the
 * return is priced again under the order lock when it is made.
 */
export async function quoteReturn(
  client: PolicyClient,
  businessId: string,
  input: { readonly orderId: string; readonly lines: readonly ReturnLineInput[] },
): Promise<ReturnQuote> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/returns/quote', {
      params: { path: { businessId } },
      body: {
        orderId: input.orderId,
        lines: input.lines.map((l) => ({ orderLineId: l.orderLineId, qty: l.qty })),
      },
    }),
  );
}

/** Body for `POST …/returns`: lines and quantities only, never an amount. */
export function returnBody(input: CreateReturnInput): Schema<'CreateReturnDto'> {
  return {
    orderId: input.orderId,
    lines: input.lines.map((l) => ({
      orderLineId: l.orderLineId,
      qty: l.qty,
      ...(l.restock ? { restock: true } : {}),
    })),
    ...(input.refundMethod ? { refundMethod: input.refundMethod } : {}),
    ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
    idempotencyKey: input.idempotencyKey,
  };
}

export async function createReturn(
  client: PolicyClient,
  businessId: string,
  input: CreateReturnInput,
): Promise<CreateReturnResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/returns', {
      params: { path: { businessId } },
      body: returnBody(input),
    }),
  );
}

// ── ORD-5: exchanges and return credit ──────────────────────────────────
//
// An exchange is two calls: `createReturn` with `refundMethod:
// 'exchange_credit'` (no money back; credit notes still issued; the credit id
// is `salesReturn.id`), then the new sale paid with the `return_credit`
// tender naming that id: an instant sale's `settle.payments[]`
// (`returnCreditTender`) or `POST …/payments` (`recordReturnCreditPayment`).
// A payment takes at most the credit's balance; what is left stays on the
// credit. Online only: never captured into the offline outbox (the sync path
// answers `OFFLINE_RETURN_CREDIT_NOT_ALLOWED`).

/** The till's view of a return credit (balance, expiry, spends). STAFF may read it. */
export async function fetchReturnCredit(
  client: PolicyClient,
  businessId: string,
  creditId: string,
): Promise<ReturnCredit> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/returns/credits/{creditId}', {
      params: { path: { businessId, creditId: creditId.trim() } },
    }),
  );
}

/** One `settle.payments[]` tender spending return credit (decimal amount in the bill's currency). */
export function returnCreditTender(
  creditId: string,
  amount: number,
): Schema<'InstantSaleTenderDto'> {
  return { method: 'return_credit', amount, returnCreditId: creditId.trim() };
}

/** `CreatePaymentDto` for a return-credit payment on an open bill. */
export function returnCreditPaymentBody(input: {
  readonly orderId: string;
  readonly creditId: string;
  readonly amount: number;
  readonly idempotencyKey: string;
}): Schema<'CreatePaymentDto'> {
  return {
    orderId: input.orderId,
    method: 'return_credit',
    amount: input.amount,
    returnCreditId: input.creditId.trim(),
    idempotencyKey: input.idempotencyKey,
  };
}

export async function recordReturnCreditPayment(
  client: PolicyClient,
  businessId: string,
  input: Parameters<typeof returnCreditPaymentBody>[0],
) {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/payments', {
      params: { path: { businessId } },
      body: returnCreditPaymentBody(input),
    }),
  );
}
