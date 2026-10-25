import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma';
import { TaxService } from '../tax.service';
import type { TaxSettings } from '../interfaces';

/** Threshold in INR above which an e-way bill is required for delivery orders. */
const EWAY_BILL_THRESHOLD = 50_000;

/**
 * `orders.einvoice_status` (`EINVOICE_ORDER_STATUSES`). RX-24 removed the
 * simulated IRN generator: an IRN only ever comes from the IRP, through the
 * bulk response import or a pasted IRN (`EinvoiceDocumentsService`), and
 * the order is then `generated`. Old rows may still say `simulated`.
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
  private readonly logger = new Logger(EinvoiceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly taxService: TaxService,
  ) {}

  /**
   * Generate an e-way bill number for delivery orders above the threshold.
   *
   * NOT A REAL E-WAY BILL. Unlike the IRN, an e-way bill number has no local
   * derivation at all — it is issued solely by the NIC e-way bill portal. The
   * value produced here is invented, so it is prefixed `SIMULATED-` to make it
   * impossible to mistake for a genuine one.
   *
   * Disabled outside non-production environments with an explicit opt-in —
   * see {@link assertSimulationAllowed}.
   */
  async generateEwayBill(
    businessId: string,
    orderId: string,
  ): Promise<EinvoiceStatusResponse> {
    this.assertSimulationAllowed();

    const taxSettings = await this.taxService.getSettings(businessId);

    this.validateEinvoicePrerequisites(taxSettings);

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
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

    // Invented value — prefixed so it can never read as a genuine NIC number.
    const timestamp = Date.now().toString(36).toUpperCase();
    const ewayBillNumber = `SIMULATED-EWB${timestamp}${orderId.substring(0, 6).toUpperCase()}`;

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
      where: { id: orderId, businessId, deletedAt: null },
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

  /**
   * Fail closed unless this deployment has explicitly opted into simulated
   * e-way bills (the IRN generator is gone since RX-24; RX-25 replaces this
   * with the e-way bill bulk file). The only values this can produce are
   * legally invalid. Emitting them silently — where an
   * operator could hand one to a customer or file against it — is worse than
   * the feature being unavailable.
   *
   * Mirrors the fail-closed convention in `lib/crypto/field-encryption.ts`.
   * When a real GSP integration lands, this gate is replaced by a provider
   * check rather than removed.
   */
  private assertSimulationAllowed(): void {
    if (process.env.NODE_ENV === 'production') {
      throw new ServiceUnavailableException(
        'E-invoicing is not available: no government IRP/GSP provider is ' +
          'integrated in this deployment. IRNs and e-way bills are only valid ' +
          'once registered with the government portal.',
      );
    }

    if (process.env.EINVOICE_ALLOW_SIMULATION !== 'true') {
      throw new ServiceUnavailableException(
        'E-invoicing is not available: no government IRP/GSP provider is ' +
          'integrated. Set EINVOICE_ALLOW_SIMULATION=true to generate ' +
          'clearly-marked simulated values for local testing only.',
      );
    }

    this.logger.warn(
      'Generating a SIMULATED e-invoice value — not registered with the ' +
        'government IRP and legally invalid. Testing use only.',
    );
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
