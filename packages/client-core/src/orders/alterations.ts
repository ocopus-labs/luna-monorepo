import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * RX-49: alteration tickets. The board (Operations › Alterations), one
 * ticket (measurements and notes opened), taking a garment in from the till
 * or an order, moving it, handing it back and cancelling it. Every figure
 * (the charge, what is still due) is the server's. Online only: never
 * captured offline (`alteration.create` is an offline-refused kind), and the
 * screens hide the writes while offline. Class C: measurements are personal
 * data, never kept on a device.
 */

export type AlterationTicket = Schema<'AlterationTicketDto'>;
export type AlterationList = Schema<'AlterationListResponseDto'>;
export type AlterationCharge = Schema<'AlterationChargeDto'>;
export type AlterationMeasurementInput = Schema<'AlterationMeasurementDto'>;
export type CreateAlterationInput = Schema<'CreateAlterationDto'>;
export type UpdateAlterationInput = Schema<'UpdateAlterationDto'>;
export type AlterationTailorOption = Schema<'AlterationTailorOptionDto'>;
export type AlterationMoveTarget = Schema<'MoveAlterationDto'>['to'];

export interface AlterationListFilters {
  readonly status?: AlterationTicket['status'];
  readonly due?: 'today' | 'overdue';
  /** A member's id, `external` or `none`. */
  readonly tailor?: string;
  readonly orderId?: string;
  readonly customerId?: string;
}

export const alterationKeys = {
  all: (businessId: string) => ['biz', businessId, 'alterations'] as const,
  list: (businessId: string, filters: AlterationListFilters = {}) =>
    ['biz', businessId, 'alterations', 'list', filters] as const,
  ticket: (businessId: string, ticketId: string) =>
    ['biz', businessId, 'alterations', 'ticket', ticketId] as const,
} as const;

export async function fetchAlterations(
  client: PolicyClient,
  businessId: string,
  filters: AlterationListFilters = {},
): Promise<AlterationList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/alterations', {
      params: {
        path: { businessId },
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.due ? { due: filters.due } : {}),
          ...(filters.tailor ? { tailor: filters.tailor } : {}),
          ...(filters.orderId ? { orderId: filters.orderId } : {}),
          ...(filters.customerId ? { customerId: filters.customerId } : {}),
        },
      },
    }),
  );
}

export async function fetchAlteration(
  client: PolicyClient,
  businessId: string,
  ticketId: string,
): Promise<AlterationTicket> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/alterations/{ticketId}', {
      params: { path: { businessId, ticketId } },
    }),
  );
  return res.ticket;
}

export async function createAlteration(
  client: PolicyClient,
  businessId: string,
  body: CreateAlterationInput,
): Promise<AlterationTicket> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/alterations', {
      params: { path: { businessId } },
      body,
    }),
  );
  return res.ticket;
}

export async function updateAlteration(
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  body: UpdateAlterationInput,
): Promise<AlterationTicket> {
  const res = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/alterations/{ticketId}', {
      params: { path: { businessId, ticketId } },
      body,
    }),
  );
  return res.ticket;
}

export async function moveAlteration(
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  to: AlterationMoveTarget,
): Promise<AlterationTicket> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/alterations/{ticketId}/move', {
      params: { path: { businessId, ticketId } },
      body: { to },
    }),
  );
  return res.ticket;
}

/**
 * Hand the garment back: 409 `ALTERATION_BALANCE_DUE` while its charge is
 * unpaid, `ALTERATION_CHARGE_VOID` when the charge was cancelled or refunded
 * (a manager may pass `waiveCharge`, audited).
 */
export async function collectAlteration(
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  opts: { waiveCharge?: boolean } = {},
): Promise<AlterationTicket> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/alterations/{ticketId}/collect', {
      params: { path: { businessId, ticketId } },
      body: opts.waiveCharge ? { waiveCharge: true } : {},
    }),
  );
  return res.ticket;
}

/** Cancel (MANAGER+); `chargeBillLeftOpen` = its separate bill still needs settling. */
export async function cancelAlteration(
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  reason: string,
): Promise<Schema<'AlterationCancelResponseDto'>> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/alterations/{ticketId}/cancel', {
      params: { path: { businessId, ticketId } },
      body: { reason },
    }),
  );
}

export function invalidateAlterations(queryClient: QueryClient, businessId: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: alterationKeys.all(businessId) });
}
