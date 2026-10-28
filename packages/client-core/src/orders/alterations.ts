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

type TicketResponse = Promise<{
  data?: { ticket: AlterationTicket };
  error?: unknown;
  response: Response;
}>;

/** The ticket out of a `{ ticket }` response. */
const ticketOf = async (call: TicketResponse): Promise<AlterationTicket> =>
  (await unwrap(call)).ticket;

const ticketPath = (businessId: string, ticketId: string) => ({
  params: { path: { businessId, ticketId } },
});

const TICKETS = '/api/v1/business/{businessId}/alterations';
const TICKET = '/api/v1/business/{businessId}/alterations/{ticketId}';

export const fetchAlteration = (
  client: PolicyClient,
  businessId: string,
  ticketId: string,
): Promise<AlterationTicket> => ticketOf(client.api.GET(TICKET, ticketPath(businessId, ticketId)));

export const createAlteration = (
  client: PolicyClient,
  businessId: string,
  body: CreateAlterationInput,
): Promise<AlterationTicket> =>
  ticketOf(client.api.POST(TICKETS, { params: { path: { businessId } }, body }));

export const updateAlteration = (
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  body: UpdateAlterationInput,
): Promise<AlterationTicket> =>
  ticketOf(client.api.PATCH(TICKET, { ...ticketPath(businessId, ticketId), body }));

export const moveAlteration = (
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  to: AlterationMoveTarget,
): Promise<AlterationTicket> =>
  ticketOf(
    client.api.POST(`${TICKET}/move` as const, {
      ...ticketPath(businessId, ticketId),
      body: { to },
    }),
  );

/**
 * Hand the garment back: 409 `ALTERATION_BALANCE_DUE` while its charge is
 * unpaid, `ALTERATION_CHARGE_VOID` when the charge was cancelled or refunded
 * (a manager may pass `waiveCharge`, audited).
 */
export const collectAlteration = (
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  opts: { waiveCharge?: boolean } = {},
): Promise<AlterationTicket> =>
  ticketOf(
    client.api.POST(`${TICKET}/collect` as const, {
      ...ticketPath(businessId, ticketId),
      body: opts.waiveCharge ? { waiveCharge: true } : {},
    }),
  );

/** Cancel (MANAGER+); `chargeBillLeftOpen` = its separate bill still needs settling. */
export const cancelAlteration = (
  client: PolicyClient,
  businessId: string,
  ticketId: string,
  reason: string,
): Promise<Schema<'AlterationCancelResponseDto'>> =>
  unwrap(
    client.api.POST(`${TICKET}/cancel` as const, {
      ...ticketPath(businessId, ticketId),
      body: { reason },
    }),
  );

export function invalidateAlterations(queryClient: QueryClient, businessId: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: alterationKeys.all(businessId) });
}
