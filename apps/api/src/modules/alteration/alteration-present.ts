import { Prisma } from '@prisma/client';
import {
  alterationDueBucket,
  formatAlterationNumber,
  isOpenAlteration,
  type AlterationStatus,
} from '@ocopus/domain';
import {
  alterationChargeState,
  liveLine,
  parseSealedMeasurements,
} from 'src/lib/alterations';
import { openText } from 'src/lib/crypto';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import type {
  AlterationChargeDto,
  AlterationCustomerDto,
  AlterationTailorDto,
  AlterationTicketDto,
} from './dto/alteration.dto';

/**
 * RX-49: a ticket row → its DTO (CS-1b moved this out of the service). Pure:
 * the service reads the bills, customers, tailors and returned quantities in
 * batches and passes them in.
 */

export type Ticket = Prisma.AlterationTicketGetPayload<object>;

/** The bill fields a ticket shows (its sale and its charge bill). */
export interface OrderLite {
  id: string;
  status: string;
  orderNumber: string;
  invoiceNumber: string | null;
  items: unknown;
  balanceDue: Prisma.Decimal;
  paymentStatus: string;
  currency: string;
}

export interface CustomerLite {
  id: string;
  name: string;
  phoneLast4: string | null;
}

/** What the rows of one read share. */
export interface PresentContext {
  readonly orderById: ReadonlyMap<string, OrderLite>;
  readonly customerById: ReadonlyMap<string, CustomerLite>;
  /** Team tailors' names by user id. */
  readonly tailorById: ReadonlyMap<string, string>;
  /** Units returned per charge line. */
  readonly returned: ReadonlyMap<string, number>;
  readonly today: string;
  /** Open the measurements and notes. */
  readonly detail: boolean;
}

const unique = (ids: (string | null)[]): string[] =>
  [...new Set(ids.filter(Boolean))] as string[];

/** The ids a batch of rows needs read. */
export function presentIds(rows: Ticket[]) {
  return {
    orderIds: [
      ...new Set(
        rows.flatMap((r) =>
          r.chargeOrderId ? [r.orderId, r.chargeOrderId] : [r.orderId],
        ),
      ),
    ],
    customerIds: unique(rows.map((r) => r.customerId)),
    tailorIds: unique(rows.map((r) => r.tailorUserId)),
    chargeLineIds: rows.flatMap((r) =>
      r.chargeItemId ? [r.chargeItemId] : [],
    ),
  };
}

function customerDto(
  r: Ticket,
  customerById: PresentContext['customerById'],
): AlterationCustomerDto | null {
  const customer = r.customerId ? customerById.get(r.customerId) : null;
  if (!customer) return null;
  return {
    id: customer.id,
    name: customer.name,
    phoneLast4: customer.phoneLast4 ?? null,
  };
}

function tailorDto(
  r: Ticket,
  tailorById: PresentContext['tailorById'],
): AlterationTailorDto | null {
  if (r.tailorUserId) {
    return {
      userId: r.tailorUserId,
      name: tailorById.get(r.tailorUserId) ?? '',
      external: false,
    };
  }
  return r.tailorName
    ? { userId: null, name: r.tailorName, external: true }
    : null;
}

type ChargedTicket = Ticket & { chargeMode: string; chargeItemId: string };

const isCharged = (
  r: Ticket,
  chargeOrder: OrderLite | undefined,
): r is ChargedTicket => Boolean(r.chargeMode && chargeOrder && r.chargeItemId);

function chargeDto(
  r: Ticket,
  chargeOrder: OrderLite | undefined,
  returned: PresentContext['returned'],
): AlterationChargeDto | null {
  if (!isCharged(r, chargeOrder) || !chargeOrder) return null;
  const chargeLine = liveLine(chargeOrder.items, r.chargeItemId);
  const state = alterationChargeState(
    chargeOrder,
    r.chargeItemId,
    returned.get(r.chargeItemId) ?? 0,
  );
  return {
    mode: r.chargeMode as 'line' | 'separate',
    orderId: chargeOrder.id,
    orderNumber: chargeOrder.orderNumber,
    orderItemId: r.chargeItemId,
    itemName: chargeLine?.name ?? '',
    lineAmount: roundMoney(Number(chargeLine?.totalPrice) || 0),
    balanceDue: roundMoney(Number(chargeOrder.balanceDue) || 0),
    paid: state === 'paid',
    state,
    currency: chargeOrder.currency,
  };
}

/** Measurements and notes: opened for the counter, empty for the accountant. */
function detailFields(r: Ticket, detail: boolean) {
  if (!detail) return { measurements: [], notes: null };
  return {
    measurements: parseSealedMeasurements(r.measurements),
    notes: openText(r.notes),
  };
}

export function ticketDto(r: Ticket, ctx: PresentContext): AlterationTicketDto {
  const order = ctx.orderById.get(r.orderId);
  const chargeOrder = r.chargeOrderId
    ? ctx.orderById.get(r.chargeOrderId)
    : undefined;
  const dueDate = r.dueDate.toISOString().slice(0, 10);
  return {
    id: r.id,
    ticketNumber: r.ticketNumber,
    number: formatAlterationNumber(r.ticketNumber),
    status: r.status as AlterationStatus,
    orderId: r.orderId,
    orderNumber: order?.orderNumber ?? '',
    invoiceNumber: order?.invoiceNumber ?? null,
    orderItemId: r.orderItemId,
    itemName: r.itemName,
    customer: customerDto(r, ctx.customerById),
    work: r.work,
    description: r.description,
    ...detailFields(r, ctx.detail),
    tailor: tailorDto(r, ctx.tailorById),
    dueDate,
    dueBucket: isOpenAlteration(r.status)
      ? alterationDueBucket(dueDate, ctx.today)
      : null,
    charge: chargeDto(r, chargeOrder, ctx.returned),
    notifyCustomer: r.notifyCustomer,
    locale: r.locale,
    readyAt: r.readyAt,
    notifiedAt: r.notifiedAt,
    notifyResult: r.notifyResult,
    collectedAt: r.collectedAt,
    cancelledAt: r.cancelledAt,
    cancelReason: r.cancelReason,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
