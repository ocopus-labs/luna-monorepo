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
  list: (businessId: string, orderId?: string) =>
    ['biz', businessId, 'returns', 'list', orderId ?? null] as const,
};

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

export async function fetchReturns(
  client: PolicyClient,
  businessId: string,
  orderId?: string,
): Promise<SalesReturn[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/returns', {
      params: { path: { businessId }, query: orderId ? { orderId } : {} },
    }),
  );
  return res.returns;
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
