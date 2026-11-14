// CH-10: the ESC/POS receipt (OrderService.getThermalReceiptData, unchanged):
// one read, the receipt summary (`buildOrderReceipt`, the same builder as the
// per-order receipt), the e-invoice and e-way bill, then the sections.
import type { BusinessId, OrderId } from '@ocopus/domain';
import type { PrintService, ReceiptData } from 'src/lib/common';
import { einvoicePrintFor, ewayBillPrintFor } from 'src/lib/einvoice';
import type { PrismaService } from 'src/modules/prisma';
import type { OrderItem, OrderPricing } from '../interfaces';
import { orderLoyaltyLine } from 'src/lib/loyalty';
import { buildOrderReceipt } from '../order-receipt';
import { salespeopleNames } from '../queries/salespeople';
import { thermalLines } from './thermal-lines';
import { readThermalOrder } from './thermal-order';
import {
  documentsSection,
  headerSection,
  identitySection,
  taxAndTenderSection,
  totalsSection,
} from './thermal-sections';

/** What the thermal receipt needs from OrderService. */
export interface ThermalReceiptDeps {
  prisma: PrismaService;
  printService: Pick<PrintService, 'generateReceipt'>;
}

/** Which order's receipt. */
export interface ThermalReceiptRequest {
  businessId: BusinessId;
  orderId: OrderId;
}

/** The order's thermal receipt, encoded for the printer. */
export async function thermalReceipt(
  req: ThermalReceiptRequest,
  deps: ThermalReceiptDeps,
): Promise<Buffer> {
  const { businessId, orderId } = req;
  const { prisma } = deps;
  const order = await readThermalOrder(prisma, businessId, orderId);
  const pricing = order.pricing as unknown as OrderPricing;
  const salespeople = await salespeopleNames(prisma, businessId, order);
  const summary = buildOrderReceipt(
    order,
    order.payments,
    order.business,
    salespeople,
  );
  // RX-24: the IRP's signed QR and IRN on a B2B tax invoice.
  const einvoice = await einvoicePrintFor(prisma, businessId, order);
  // RX-25: the e-way bill number, date and validity.
  const ewayBill = await ewayBillPrintFor(prisma, businessId, order);
  // CQ-26: the points the bill earned and the balance after.
  const loyalty = await orderLoyaltyLine(prisma, businessId, orderId);

  const receiptData: ReceiptData = {
    ...headerSection(order, summary),
    ...taxAndTenderSection(summary),
    ...identitySection(order, summary, salespeople),
    items: thermalLines(order.items as unknown as OrderItem[], summary.lines),
    ...totalsSection(pricing, summary),
    ...documentsSection(order, summary, { einvoice, ewayBill }),
    ...(loyalty && { loyalty }),
  };

  const encoded = deps.printService.generateReceipt(receiptData);
  return Buffer.from(encoded);
}
