import { type AlterationSlipData, type AlterationTicket } from '@ocopus/client-core';
import { devicePrinting } from '$lib/print/device-printing.svelte';
import { dueDateLabelEn, workLabelEn } from './format';

/**
 * RX-49: the alteration slip from the server's ticket (never a cart):
 * customer copy (number, item, work, due date) + shop copy (with the
 * tailor, measurements, notes and the customer's first name and last four).
 * English, like bills (decision D1).
 */
export function slipData(ticket: AlterationTicket, businessName: string): AlterationSlipData {
  const first = ticket.customer?.name?.trim().split(/\s+/)[0] ?? '';
  const last4 = ticket.customer?.phoneLast4;
  const charge = ticket.charge;
  return {
    businessName,
    ticketNumber: ticket.number,
    itemName: ticket.itemName,
    orderNumber: ticket.invoiceNumber ?? ticket.orderNumber,
    work: ticket.work.map(workLabelEn),
    description: ticket.description,
    dueDate: dueDateLabelEn(ticket.dueDate),
    tailorName: ticket.tailor?.name ?? null,
    measurements: ticket.measurements,
    notes: ticket.notes,
    customerLabel: first ? (last4 ? `${first} (xx${last4})` : first) : null,
    charge: charge
      ? `${charge.itemName}, ${charge.state === 'paid' ? 'paid' : charge.state === 'void' ? 'cancelled' : 'to pay'}`
      : null,
    timestamp: ticket.createdAt,
  };
}

/** Prints on this device's receipt printer; false = none here (use the browser print). */
export async function printSlipOnDevice(
  ticket: AlterationTicket,
  businessName: string,
  timezone: string,
): Promise<boolean> {
  const till = await devicePrinting.till(timezone);
  if (!till) return false;
  return (await till.printAlterationSlip(slipData(ticket, businessName))) !== null;
}
