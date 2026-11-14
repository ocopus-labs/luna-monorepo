import {
  inclusiveTaxSummary,
  printedPaymentMethod,
  registeredGstinOf,
  section95BillLine,
} from '@ocopus/domain';
import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma';
import { MailService } from 'src/modules/mail';
import { einvoicePrintFor, ewayBillPrintFor } from 'src/lib/einvoice';
import {
  PdfService,
  InvoicePdfData,
} from 'src/lib/common/services/pdf.service';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';
import { Prisma } from '@prisma/client';
import { openContact, openText, sealText } from 'src/lib/crypto';
import { loyaltyEmailLine, orderLoyaltyLine } from 'src/lib/loyalty';

/**
 * A receipt delivery as staff see it: the recipient masked (it is sealed at
 * rest, compliance PR-2), never the address or the ciphertext.
 */
function presentReceiptDelivery<
  T extends { recipient: string; channel: string },
>(row: T): T {
  const plain = openText(row.recipient) ?? '';
  const masked = plain.includes('@') ? maskEmail(plain) : maskPhone(plain);
  return { ...row, recipient: masked };
}

/** `text` with the recipient and any email address in it masked. */
export function scrubRecipient(text: string, recipient: string): string {
  let out = recipient ? text.split(recipient).join(maskEmail(recipient)) : text;
  out = out.replace(/[^\s<>()"',;:]+@[^\s<>()"',;:]+\.[A-Za-z]{2,}/g, (m) =>
    maskEmail(m),
  );
  return out;
}

@Injectable()
export class ReceiptDeliveryService {
  private readonly logger = new Logger(ReceiptDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly pdfService: PdfService,
  ) {}

  /**
   * Send a receipt for an order by email.
   *
   * WhatsApp receipts are retired with the Twilio provider (WA-09): its
   * free-form messages only deliver inside a 24 h window the customer opened,
   * so a business-initiated receipt mostly failed. Phase B brings them back on
   * an approved `bill_v1` template (restroiq-gaps-brief §1.9, WA-10).
   */
  async sendReceipt(
    businessId: string,
    orderId: string,
    channel: string,
    recipient: string,
    createdBy: string,
  ) {
    if (channel === 'whatsapp') {
      throw new BadRequestException({
        code: 'RECEIPT_CHANNEL_UNAVAILABLE',
        message:
          'Receipts on WhatsApp are not available yet. Send the receipt by email.',
      });
    }
    if (channel !== 'email') {
      throw new BadRequestException('Invalid channel. Must be "email".');
    }

    // Fetch order with items and payment
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
      include: {
        orderItems: true,
        payments: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
        },
        business: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const invoiceData = await this.invoiceDataFor(order);
    const latestPayment = order.payments[0] || null;

    // Generate PDF
    let pdfBuffer: Buffer;
    try {
      pdfBuffer = await this.pdfService.generateInvoice(invoiceData);
    } catch (error) {
      const errorMsg =
        error instanceof Error ? error.message : 'PDF generation failed';
      this.logger.error(
        `PDF generation failed for order ${orderId}: ${errorMsg}`,
      );

      // Record failure
      const failed = await this.prisma.receiptDelivery.create({
        data: {
          businessId,
          orderId,
          paymentId: latestPayment?.id || null,
          channel,
          recipient: sealText(recipient, { untrusted: true }) ?? '',
          status: 'failed',
          error: `PDF generation failed: ${errorMsg}`,
          createdBy,
        },
      });
      return presentReceiptDelivery(failed);
    }

    // Attempt delivery
    let deliveryStatus = 'sent';
    let deliveryError: string | null = null;

    try {
      await this.sendViaEmail(recipient, invoiceData, pdfBuffer);
    } catch (error) {
      deliveryStatus = 'failed';
      // A provider error often quotes the address ("550 <a@b.co> rejected"):
      // masked before it is stored or logged (compliance PR-2).
      deliveryError = scrubRecipient(
        error instanceof Error ? error.message : 'Delivery failed',
        recipient,
      );
      this.logger.error(
        `Receipt delivery failed (${channel}) for order ${orderId}: ${deliveryError}`,
      );
    }

    // Create delivery record
    const delivery = await this.prisma.receiptDelivery.create({
      data: {
        businessId,
        orderId,
        paymentId: latestPayment?.id || null,
        channel,
        recipient: sealText(recipient, { untrusted: true }) ?? '',
        status: deliveryStatus,
        error: deliveryError,
        sentAt: deliveryStatus === 'sent' ? new Date() : null,
        createdBy,
      },
    });

    return presentReceiptDelivery(delivery);
  }

  /**
   * List all receipt deliveries for an order.
   */
  async getDeliveries(businessId: string, orderId: string) {
    // Ensure order exists and belongs to this business
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, businessId, deletedAt: null },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const rows = await this.prisma.receiptDelivery.findMany({
      where: { businessId, orderId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => presentReceiptDelivery(r));
  }

  /**
   * The invoice data with what is looked up beside the order: RX-24 the
   * IRP's signed QR, RX-25 the e-way bill, CQ-26 the points the bill earned.
   */
  private async invoiceDataFor(order: InvoiceOrder): Promise<InvoicePdfData> {
    // The order was read inside its business; its own id scopes the rest.
    const businessId = order.businessId;
    const data = buildInvoicePdfData(order);
    data.einvoice = await einvoicePrintFor(this.prisma, businessId, order);
    data.ewayBill = await ewayBillPrintFor(this.prisma, businessId, order);
    data.loyalty = await orderLoyaltyLine(this.prisma, businessId, order.id);
    return data;
  }

  /**
   * Send receipt via email using MailService.
   */
  private async sendViaEmail(
    to: string,
    data: InvoicePdfData,
    pdfBuffer: Buffer,
  ) {
    const subject = `Receipt - ${data.invoiceNumber} from ${data.businessName}`;
    const html = this.buildReceiptEmailHtml(data);
    const text = `Receipt ${data.invoiceNumber} from ${data.businessName}. Total: ${data.total.toFixed(2)}`;

    // MailService.send does not support attachments natively via Resend's basic send.
    // We send a rich HTML email with the receipt details inline.
    await this.mailService.send({
      to,
      subject,
      html,
      text,
    });

    this.logger.log(
      `Receipt email sent to ${maskEmail(to)} for invoice ${data.invoiceNumber}`,
    );
  }

  /**
   * Build a simple HTML email body for the receipt.
   */
  private buildReceiptEmailHtml(data: InvoicePdfData): string {
    const itemRows = data.items
      .map(
        (item) =>
          `<tr>
            <td style="padding:6px 12px;border-bottom:1px solid #eee;">${item.name}</td>
            <td style="padding:6px 12px;border-bottom:1px solid #eee;text-align:right;">${item.quantity}</td>
            <td style="padding:6px 12px;border-bottom:1px solid #eee;text-align:right;">${item.rate.toFixed(2)}</td>
            <td style="padding:6px 12px;border-bottom:1px solid #eee;text-align:right;">${item.amount.toFixed(2)}</td>
          </tr>`,
      )
      .join('');

    const taxRows = (data.taxBreakdown || [])
      .map(
        (t) =>
          `<tr><td colspan="3" style="padding:4px 12px;text-align:right;">${t.name} (${t.rate})</td><td style="padding:4px 12px;text-align:right;">${t.amount.toFixed(2)}</td></tr>`,
      )
      .join('');

    const discountRow = data.discount
      ? `<tr><td colspan="3" style="padding:4px 12px;text-align:right;">Discount</td><td style="padding:4px 12px;text-align:right;">-${data.discount.toFixed(2)}</td></tr>`
      : '';

    return `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
        <h2 style="text-align:center;">${data.businessName}</h2>
        ${data.businessAddress ? `<p style="text-align:center;color:#666;">${data.businessAddress}</p>` : ''}
        ${data.gstin ? `<p style="text-align:center;color:#666;">GSTIN: ${data.gstin}</p>` : ''}
        <hr/>
        <p><strong>Invoice:</strong> ${data.invoiceNumber} &nbsp; <strong>Date:</strong> ${data.date.toLocaleDateString()}</p>
        ${data.customerName ? `<p><strong>Customer:</strong> ${data.customerName}</p>` : ''}
        <table style="width:100%;border-collapse:collapse;margin:16px 0;">
          <thead>
            <tr style="background:#f5f5f5;">
              <th style="padding:8px 12px;text-align:left;">Item</th>
              <th style="padding:8px 12px;text-align:right;">Qty</th>
              <th style="padding:8px 12px;text-align:right;">Rate</th>
              <th style="padding:8px 12px;text-align:right;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${itemRows}
          </tbody>
          <tfoot>
            <tr><td colspan="3" style="padding:4px 12px;text-align:right;">Subtotal</td><td style="padding:4px 12px;text-align:right;">${data.subtotal.toFixed(2)}</td></tr>
            ${taxRows}
            ${discountRow}
            <tr style="font-weight:bold;font-size:1.1em;"><td colspan="3" style="padding:8px 12px;text-align:right;">Total</td><td style="padding:8px 12px;text-align:right;">${data.total.toFixed(2)}</td></tr>
          </tfoot>
        </table>
        <p>Paid via <strong>${data.paymentMethod}</strong>: ${data.amountPaid.toFixed(2)}</p>
        ${loyaltyEmailLine(data.loyalty)}
        <hr/>
        <p style="text-align:center;color:#999;font-size:12px;">Thank you for your purchase!</p>
      </div>
    `;
  }
}

/** The order, as loaded for an invoice: items, live payments, the business. */
export type InvoiceOrder = Prisma.OrderGetPayload<{
  include: { orderItems: true; payments: true; business: true };
}>;

/**
 * The invoice PDF data for an order (pure; exported so the tenant
 * offboarding e2e can prove an offboarded order still renders, compliance
 * PR-3). The guest copy is opened here only; an erased one reads
 * "Erased customer" with no phone.
 */
export function buildInvoicePdfData(order: InvoiceOrder): InvoicePdfData {
  const restaurant = order.business;
  const address =
    typeof restaurant.address === 'object' && restaurant.address
      ? (restaurant.address as Record<string, any>)
      : {};
  const contact =
    typeof restaurant.contact === 'object' && restaurant.contact
      ? (restaurant.contact as Record<string, any>)
      : {};
  const pricing =
    typeof order.pricing === 'object' && order.pricing
      ? (order.pricing as Record<string, any>)
      : {};
  // Sealed at rest (compliance PR-2): opened for the invoice only.
  const customerInfo = openContact(order.customerInfo) as Record<string, any>;

  const latestPayment = order.payments[0] || null;

  return {
    businessName: restaurant.name,
    businessAddress: address.full || address.street || undefined,
    businessPhone: contact.phone || undefined,
    // QA-F1 (RCP-1): the registration saved in Settings › Tax first.
    gstin:
      registeredGstinOf(restaurant.settings) ||
      (restaurant.businessInfo as Record<string, any>)?.gstin ||
      undefined,
    invoiceNumber: order.invoiceNumber || order.orderNumber,
    date: order.createdAt,
    customerName: customerInfo.name || undefined,
    customerPhone: customerInfo.phone || undefined,
    items: order.orderItems.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      rate: Number(item.unitPrice),
      amount: Number(item.totalPrice),
    })),
    subtotal: pricing.subtotal ?? 0,
    taxBreakdown: pricing.taxes || undefined,
    discount: pricing.discount ?? undefined,
    total: pricing.total ?? pricing.grandTotal ?? 0,
    // QA-F1 (RCP-2): the tender's printed word, never the stored code.
    paymentMethod: latestPayment
      ? printedPaymentMethod(latestPayment.method)
      : 'unpaid',
    amountPaid: latestPayment ? Number(latestPayment.amount) : 0,
    // AG-03: a 9(5) app order is a bill with the operator's GST line.
    ...(order.taxRegime === 'ecom_9_5' && {
      taxNote: section95BillLine(order.channel),
    }),
    // TAX-2: the GST inside tag prices, under the totals.
    ...(() => {
      const incl = inclusiveTaxSummary(order.pricing);
      return incl
        ? {
            taxInclusive: {
              taxableValue: incl.taxableValue,
              taxIncluded: incl.taxIncluded,
            },
          }
        : {};
    })(),
  };
}
