import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { TaxService } from '../tax.service';
import { generateIrn } from './irn-generator';
import type { TaxSettings } from '../interfaces';

/** Threshold in INR above which an e-way bill is required for delivery orders. */
const EWAY_BILL_THRESHOLD = 50_000;

export type EinvoiceStatus =
  | 'pending'
  | 'generated'
  | 'registered'
  | 'failed';

export interface EinvoiceStatusResponse {
  id: string;
  irn: string | null;
  irnGeneratedAt: Date | null;
  ewayBillNumber: string | null;
  einvoiceStatus: string | null;
}

@Injectable()
export class EinvoiceService {
  private readonly logger = new Logger(EinvoiceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
  ) {}

  /**
   * Generate an IRN for a given order.
   *
   * NOTE: NIC API integration is stubbed. The IRN is computed locally using
   * SHA-256 and stored with status 'generated'. Actual NIC registration
   * (status 'registered') would require government API credentials.
   */
  async generateIrn(
    businessId: string,
    orderId: string,
  ): Promise<EinvoiceStatusResponse> {
    const taxSettings = await this.taxService.getSettings(businessId);

    this.validateEinvoicePrerequisites(taxSettings);

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      select: {
        id: true,
        invoiceNumber: true,
        irn: true,
        einvoiceStatus: true,
        paymentStatus: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.irn) {
      throw new BadRequestException(
        'IRN has already been generated for this order',
      );
    }

    if (!order.invoiceNumber) {
      throw new BadRequestException(
        'Order must have an invoice number before generating an IRN',
      );
    }

    const financialYear = this.taxService.getCurrentFinancialYear(
      taxSettings.financialYearStart,
    );

    const irn = generateIrn(
      taxSettings.registrationNumber, // Supplier GSTIN
      financialYear,
      'INV', // Document type
      order.invoiceNumber,
    );

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        irn,
        irnGeneratedAt: new Date(),
        einvoiceStatus: 'generated' as EinvoiceStatus,
      },
      select: {
        id: true,
        irn: true,
        irnGeneratedAt: true,
        ewayBillNumber: true,
        einvoiceStatus: true,
      },
    });

    this.logger.log(
      `IRN generated for order ${orderId}: ${irn.substring(0, 16)}...`,
    );

    return updated;
  }

  /**
   * Generate an e-way bill number for delivery orders above the threshold.
   *
   * NOTE: In production, this would call the NIC e-way bill API. Here we
   * generate a deterministic stub number for development/testing.
   */
  async generateEwayBill(
    businessId: string,
    orderId: string,
  ): Promise<EinvoiceStatusResponse> {
    const taxSettings = await this.taxService.getSettings(businessId);

    this.validateEinvoicePrerequisites(taxSettings);

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      select: {
        id: true,
        orderType: true,
        pricing: true,
        ewayBillNumber: true,
        irn: true,
        einvoiceStatus: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.ewayBillNumber) {
      throw new BadRequestException(
        'E-way bill has already been generated for this order',
      );
    }

    // Validate order type - e-way bill is for delivery / movement of goods
    if (order.orderType !== 'delivery') {
      throw new BadRequestException(
        'E-way bill is only applicable for delivery orders',
      );
    }

    const pricing = order.pricing as { total?: number };
    const total = pricing?.total ?? 0;

    if (total < EWAY_BILL_THRESHOLD) {
      throw new BadRequestException(
        `E-way bill is only required for orders above Rs ${EWAY_BILL_THRESHOLD.toLocaleString('en-IN')}. Order total: Rs ${total.toLocaleString('en-IN')}`,
      );
    }

    // Stub: generate a deterministic e-way bill number
    const timestamp = Date.now().toString(36).toUpperCase();
    const ewayBillNumber = `EWB${timestamp}${orderId.substring(0, 6).toUpperCase()}`;

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        ewayBillNumber,
      },
      select: {
        id: true,
        irn: true,
        irnGeneratedAt: true,
        ewayBillNumber: true,
        einvoiceStatus: true,
      },
    });

    this.logger.log(
      `E-way bill generated for order ${orderId}: ${ewayBillNumber}`,
    );

    return updated;
  }

  /**
   * Get the current e-invoice status for an order.
   */
  async getEinvoiceStatus(
    businessId: string,
    orderId: string,
  ): Promise<EinvoiceStatusResponse> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      select: {
        id: true,
        irn: true,
        irnGeneratedAt: true,
        ewayBillNumber: true,
        einvoiceStatus: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return order;
  }

  private validateEinvoicePrerequisites(taxSettings: TaxSettings): void {
    if (!taxSettings.enabled) {
      throw new BadRequestException(
        'Tax compliance must be enabled before generating e-invoices',
      );
    }

    if (taxSettings.regime !== 'gst_india') {
      throw new BadRequestException(
        'E-invoicing is currently only supported for GST India regime',
      );
    }

    if (!taxSettings.registrationNumber) {
      throw new BadRequestException(
        'GSTIN must be configured in tax settings before generating e-invoices',
      );
    }

    if (!taxSettings.gstConfig?.eInvoiceEnabled) {
      throw new BadRequestException(
        'E-invoice must be enabled in GST configuration',
      );
    }
  }
}
