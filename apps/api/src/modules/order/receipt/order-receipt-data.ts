// CH-10: the per-order receipt (OrderService.getOrderReceipt, unchanged):
// the whole bill and every payment on it, from stored server figures.
import type { BusinessId, OrderId } from '@ocopus/domain';
import { NotFoundException } from '@nestjs/common';
import { einvoicePrintFor, ewayBillPrintFor } from 'src/lib/einvoice';
import {
  loadMenuNameTranslations,
  withLineTranslations,
} from 'src/lib/menu/menu-name-translations';
import type { PrismaService } from 'src/modules/prisma';
import type { OrderItem } from '../interfaces';
import { orderLoyaltyLine } from 'src/lib/loyalty';
import { buildOrderReceipt } from '../order-receipt';
import { salespeopleNames } from '../queries/salespeople';

function findReceiptOrder(
  prisma: PrismaService,
  businessId: BusinessId,
  orderId: OrderId,
) {
  return prisma.order.findFirst({
    where: { id: orderId, businessId, deletedAt: null },
    include: {
      table: { select: { displayName: true, tableNumber: true } },
      staff: { select: { name: true } },
      business: {
        select: {
          name: true,
          type: true,
          logo: true,
          address: true,
          contact: true,
          businessInfo: true,
          // QA-F1 (RCP-1): the GST registration lives in `settings.tax`.
          settings: true,
        },
      },
    },
  });
}

/**
 * The bill's local-language line (i18n PR 3 decision D1) reads each line's
 * Hindi / Marathi name (i18n PR 4): guest lines keep theirs, staff lines
 * take the menu's. Names only; amounts are untouched.
 */
async function translatedLines(
  prisma: PrismaService,
  businessId: BusinessId,
  items: unknown,
): Promise<OrderItem[]> {
  const lines = (items ?? []) as unknown as OrderItem[];
  const names = await loadMenuNameTranslations(
    prisma,
    businessId,
    lines.filter((l) => !l.translations).map((l) => l.menuItemId),
  );
  return withLineTranslations(lines, names);
}

/**
 * The per-order receipt (BE-POS-07): the whole bill and every payment on
 * it, from stored server figures. No customer data.
 */
export async function orderReceiptData(
  prisma: PrismaService,
  businessId: BusinessId,
  orderId: OrderId,
) {
  const order = await findReceiptOrder(prisma, businessId, orderId);
  if (!order) throw new NotFoundException('Order not found');
  const payments = await prisma.payment.findMany({
    where: { orderId, businessId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  const lines = await translatedLines(prisma, businessId, order.items);
  // RX-24: the IRP's IRN and signed QR, once issued (tenant-scoped).
  const einvoice = await einvoicePrintFor(prisma, businessId, order);
  // RX-25: the e-way bill number the portal issued (tenant-scoped).
  const ewayBill = await ewayBillPrintFor(prisma, businessId, order);
  const salespeople = await salespeopleNames(prisma, businessId, order);
  // CQ-26: "Points earned · Balance" when the bill earned points.
  const loyalty = await orderLoyaltyLine(prisma, businessId, orderId);
  return {
    receipt: {
      ...buildOrderReceipt(
        { ...order, items: lines as unknown as typeof order.items },
        payments,
        order.business,
        salespeople,
      ),
      einvoice,
      ewayBill,
      loyalty,
    },
  };
}
