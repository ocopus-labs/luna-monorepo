import { section95BillLine } from '@ocopus/domain';
import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailService } from 'src/modules/mail/mail.service';
import {
  PdfService,
  InvoicePdfData,
} from 'src/lib/common/services/pdf.service';
import { WhatsappProvider } from './whatsapp/whatsapp.provider';
import { maskEmail, maskPhone } from 'src/lib/common/utils/pii-mask';

@Injectable()
export class ReceiptDeliveryService {
  private readonly logger = new Logger(ReceiptDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    private readonly pdfService: PdfService,
    private readonly whatsappProvider: WhatsappProvider,
  ) {}

  /**
   * Send a receipt for an order via the specified channel (email or whatsapp).
   */
  async sendReceipt(
    businessId: string,
    orderId: string,
    channel: string,
    recipient: string,
    createdBy: string,
  ) {
    if (!['email', 'whatsapp'].includes(channel)) {
      throw new BadRequestException(
        'Invalid channel. Must be "email" or "whatsapp".',
      );
    }

    // Fetch order with items and payment
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      include: {
        orderItems: true,
        payments: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
        },
        restaurant: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Build invoice PDF data
    const restaurant = order.restaurant;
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
    const customerInfo =
      typeof order.customerInfo === 'object' && order.customerInfo
        ? (order.customerInfo as Record<string, any>)
        : {};

    const latestPayment = order.payments[0] || null;

    const invoiceData: InvoicePdfData = {
      businessName: restaurant.name,
      businessAddress: address.full || address.street || undefined,
      businessPhone: contact.phone || undefined,
      gstin:
        (restaurant.businessInfo as Record<string, any>)?.gstin || undefined,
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
      paymentMethod: latestPayment?.method || 'unpaid',
      amountPaid: latestPayment ? Number(latestPayment.amount) : 0,
      // AG-03: a 9(5) app order is a bill with the operator's GST line.
      ...(order.taxRegime === 'ecom_9_5' && {
        taxNote: section95BillLine(order.channel),
      }),
    };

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
      return this.prisma.receiptDelivery.create({
        data: {
          restaurantId: businessId,
          orderId,
          paymentId: latestPayment?.id || null,
          channel,
          recipient,
          status: 'failed',
          error: `PDF generation failed: ${errorMsg}`,
          createdBy,
        },
      });
    }

    // Attempt delivery
    let deliveryStatus = 'sent';
    let deliveryError: string | null = null;

    try {
      if (channel === 'email') {
        await this.sendViaEmail(recipient, invoiceData, pdfBuffer);
      } else {
        await this.sendViaWhatsapp(recipient, invoiceData);
      }
    } catch (error) {
      deliveryStatus = 'failed';
      deliveryError =
        error instanceof Error ? error.message : 'Delivery failed';
      this.logger.error(
        `Receipt delivery failed (${channel}) for order ${orderId}: ${deliveryError}`,
      );
    }

    // Create delivery record
    const delivery = await this.prisma.receiptDelivery.create({
      data: {
        restaurantId: businessId,
        orderId,
        paymentId: latestPayment?.id || null,
        channel,
        recipient,
        status: deliveryStatus,
        error: deliveryError,
        sentAt: deliveryStatus === 'sent' ? new Date() : null,
        createdBy,
      },
    });

    return delivery;
  }

  /**
   * List all receipt deliveries for an order.
   */
  async getDeliveries(businessId: string, orderId: string) {
    // Ensure order exists and belongs to this business
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return this.prisma.receiptDelivery.findMany({
      where: { restaurantId: businessId, orderId },
      orderBy: { createdAt: 'desc' },
    });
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
   * Send receipt via WhatsApp.
   */
  private async sendViaWhatsapp(to: string, data: InvoicePdfData) {
    const body =
      `Receipt from ${data.businessName}\n` +
      `Invoice: ${data.invoiceNumber}\n` +
      `Date: ${data.date.toLocaleDateString()}\n` +
      `Items: ${data.items.length}\n` +
      `Total: ${data.total.toFixed(2)}\n` +
      `Paid: ${data.amountPaid.toFixed(2)} via ${data.paymentMethod}\n` +
      `\nThank you for your purchase!`;

    const result = await this.whatsappProvider.sendMessage(to, body);

    if (!result.success) {
      throw new Error(result.error || 'WhatsApp delivery failed');
    }

    this.logger.log(
      `Receipt WhatsApp sent to ${maskPhone(to)} for invoice ${data.invoiceNumber}`,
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
        <hr/>
        <p style="text-align:center;color:#999;font-size:12px;">Thank you for your purchase!</p>
      </div>
    `;
  }
}
