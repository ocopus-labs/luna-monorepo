import { Prisma } from '@prisma/client';
import {
  alterationChargeInvalid,
  isChargeItem,
  liveLine,
  normalizeDescription,
  normalizeMeasurements,
  normalizeTailor,
  normalizeWork,
  sealMeasurements,
  sealNotes,
} from 'src/lib/alterations';
import type { CreateAlterationDto } from './dto/alteration.dto';

/**
 * RX-49: the pure parts of taking a garment in (CS-1b moved them out of the
 * service): the checked ticket fields, the charge shape, the insert's data
 * and audit details, and the merged-customer walk.
 */

/** The catalog fields a charge reads (from the pricing menu). */
export interface CatalogItemLite {
  id: string;
  name?: string | null;
  price?: number | string | null;
  taxCode?: string | null;
  isAvailable?: boolean | null;
}

/** The charge, checked before anything is written. */
export interface TicketCharge {
  mode: 'line' | 'separate';
  orderId?: string;
  orderItemId?: string;
  menuItem?: CatalogItemLite;
}

/** The request's ticket fields, normalized and sealed (throws on a bad one). */
export function ticketFields(dto: CreateAlterationDto) {
  const work = normalizeWork(dto.work);
  const description = normalizeDescription(work, dto.description);
  const measurements = normalizeMeasurements(dto.measurements);
  const notes = sealNotes(dto.notes);
  const tailor = normalizeTailor(dto.tailorUserId, dto.tailorName);
  return { work, description, measurements, notes, tailor };
}

export type TicketFields = ReturnType<typeof ticketFields>;

/** Everything the insert writes, checked. */
export interface NewTicket {
  readonly dto: CreateAlterationDto;
  readonly orderId: string;
  readonly garment: { id: string; name: string };
  readonly customerId: string | null;
  readonly fields: TicketFields;
  readonly dueDate: string;
  readonly charge: TicketCharge | null;
}

export function ticketCreateData(
  businessId: string,
  ticketNumber: number,
  createdBy: string,
  t: NewTicket,
): Prisma.AlterationTicketUncheckedCreateInput {
  const { dto, fields, charge } = t;
  return {
    businessId,
    ticketNumber,
    orderId: t.orderId,
    orderItemId: t.garment.id,
    itemName: t.garment.name.slice(0, 200),
    customerId: t.customerId,
    work: fields.work,
    description: fields.description,
    measurements: sealMeasurements(fields.measurements),
    notes: fields.notes,
    tailorUserId: fields.tailor.tailorUserId,
    tailorName: fields.tailor.tailorName,
    dueDate: new Date(`${t.dueDate}T00:00:00Z`),
    status: 'received',
    chargeMode: charge?.mode ?? null,
    chargeOrderId: charge?.orderId ?? null,
    chargeItemId: charge?.orderItemId ?? null,
    notifyCustomer: dto.notifyCustomer === true,
    locale: dto.locale ?? null,
    idempotencyKey: dto.idempotencyKey,
    createdBy,
  };
}

/** The `alteration.created` audit details: ids only. */
export function createdAuditDetails(ticketNumber: number, t: NewTicket) {
  return {
    ticketNumber,
    orderId: t.orderId,
    orderItemId: t.garment.id,
    customerId: t.customerId,
    chargeMode: t.charge?.mode ?? null,
    chargeOrderId: t.charge?.orderId ?? null,
    dueDate: t.dueDate,
  };
}

/** A catalog item a separate charge may bill: present, available, SAC 9987/9988. */
export function billableChargeItem(
  item: CatalogItemLite | undefined,
): item is CatalogItemLite {
  if (!item || item.isAvailable === false) return false;
  return isChargeItem(item);
}

/** A catalog item that is an alteration service (SAC 9987/9988). */
export const serviceItem = (
  item: CatalogItemLite | undefined,
): item is CatalogItemLite => item !== undefined && isChargeItem(item);

/**
 * The catalog item id of a `line` charge: a live line of the same bill,
 * not the garment itself (else a 422).
 */
export function chargeLineMenuItemId(
  items: unknown,
  lineId: string,
  garmentId: string,
): string {
  const line = liveLine(items, lineId);
  if (!line || lineId === garmentId) {
    throw alterationChargeInvalid(
      'charge.orderItemId',
      'Pick the alteration service line on this bill.',
    );
  }
  return typeof line.menuItemId === 'string' ? line.menuItemId : '';
}

export interface ChargeBill {
  id: string;
  status?: string;
  items: unknown;
}

/** No bill yet, or the keyed one was cancelled: open the next. */
export const needsBill = (bill: ChargeBill | null): boolean =>
  !bill || bill.status === 'cancelled';

/** `alteration:<key>`, then `alteration:<key>:<n>` for the next attempts. */
export const chargeBillKey = (key: string, n: number): string =>
  n === 0 ? `alteration:${key}` : `alteration:${key}:${n}`;

/** The id of the bill's first line ('' when there is none). */
export function firstLineId(bill: ChargeBill): string {
  const line = Array.isArray(bill.items)
    ? (bill.items as { id?: unknown }[])[0]
    : undefined;
  return typeof line?.id === 'string' ? line.id : '';
}

/** The refusal when the same service line already pays for a ticket. */
export const lineTaken = () =>
  alterationChargeInvalid(
    'charge.orderItemId',
    'That service line already pays for another ticket.',
  );

export const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

type CustomerRow = {
  id: string;
  status: string;
  mergedIntoId: string | null;
  erasedAt: Date | null;
} | null;

/** Missing or erased: never a ticket's customer. */
const goneCustomer = (row: CustomerRow): row is null =>
  !row || Boolean(row.erasedAt) || row.status === 'erased';

/** One step of the merge walk: the answer, or the survivor to read next. */
export function customerHop(
  row: CustomerRow,
): { id: string | null } | { next: string } {
  if (goneCustomer(row)) return { id: null };
  if (row.status === 'merged' && row.mergedIntoId) {
    return { next: row.mergedIntoId };
  }
  return { id: row.id };
}
