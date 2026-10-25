import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma';

/**
 * `orders.einvoice_status` (`EINVOICE_ORDER_STATUSES`). RX-24 removed the
 * simulated IRN generator and RX-25 the simulated e-way bill: an IRN only
 * ever comes from the IRP (`EinvoiceDocumentsService`) and an e-way bill
 * number only from the e-way bill portal (`EwayBillService`). Old rows may
 * still say `simulated` (and an old e-way bill number `SIMULATED-…`, which
 * never prints).
 */
export type EinvoiceStatus =
  | 'pending'
  | 'simulated'
  | 'generated'
  | 'registered'
  | 'failed'
  | 'not_required'
  | 'cancelled';

export interface EinvoiceStatusResponse {
  id: string;
  irn: string | null;
  irnGeneratedAt: Date | null;
  ewayBillNumber: string | null;
  einvoiceStatus: string | null;
}

@Injectable()
export class EinvoiceService {
  constructor(private readonly prisma: PrismaService) {}

  /** The current e-invoice status of an order (the assistant's read). */
  async getEinvoiceStatus(
    businessId: string,
    orderId: string,
  ): Promise<EinvoiceStatusResponse> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      select: {
        id: true,
        irn: true,
        irnGeneratedAt: true,
        ewayBillNumber: true,
        einvoiceStatus: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    return {
      ...order,
      // An old simulated number is not an e-way bill.
      ewayBillNumber:
        order.ewayBillNumber && /^\d{12}$/.test(order.ewayBillNumber)
          ? order.ewayBillNumber
          : null,
    };
  }
}
