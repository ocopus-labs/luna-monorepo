import { printedPaymentMethod, taxRuleInvoiceNote } from '@ocopus/domain';
import { receiptDocumentTitle } from '@ocopus/print';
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
import { maskContact, openText, sealText } from 'src/lib/crypto';
// The pure receipt builders, not the order module's barrel: that pulls the
// whole Nest module graph (controllers, gateways) into this mail path.
import {
  buildOrderReceipt,
  type OrderReceipt,
} from 'src/modules/order/order-receipt';
import { salespeopleNames } from 'src/modules/order/queries/salespeople';
import { loyaltyEmailLine, orderLoyaltyLine } from 'src/lib/loyalty';
import { receiptEmailHtml } from './receipt-email';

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
    const salespeople = await salespeopleNames(this.prisma, businessId, order);
    const data = buildInvoicePdfData(order, salespeople);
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

  /** CQ-16: the receipt email's body (`receiptEmailHtml`, unit-tested). */
  private buildReceiptEmailHtml(data: InvoicePdfData): string {
    return receiptEmailHtml(data, loyaltyEmailLine(data.loyalty));
  }
}

/** The order, as loaded for an invoice: items, live payments, the business. */
export type InvoiceOrder = Prisma.OrderGetPayload<{
  include: { orderItems: true; payments: true; business: true };
}>;

/** `12.5` → `12.5%`, `5` → `5%`. */
const pct = (rate: number) => `${Number(rate.toFixed(3))}%`;

/** The invoice's lines: the receipt's (HSN and rate on a tax invoice), else the legacy rows. */
function invoiceItems(
  order: InvoiceOrder,
  receipt: OrderReceipt,
): InvoicePdfData['items'] {
  if (receipt.lines.length === 0) {
    return order.orderItems.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      rate: Number(item.unitPrice),
      amount: Number(item.totalPrice),
    }));
  }
  return receipt.lines.map((l) => {
    const note = taxRuleInvoiceNote(l.taxRule);
    return {
      name: l.name,
      quantity: l.quantity,
      rate: l.unitPrice,
      amount: l.totalPrice,
      ...(l.hsn && { hsnCode: l.hsn }),
      ...(l.taxRate !== undefined && { taxRate: l.taxRate }),
      ...(note && { taxRateNote: note }),
      ...(l.mrp && { mrp: l.mrp }),
    };
  });
}

/** The GST lines: the receipt's heads, else a legacy row's `pricing.taxes`. */
function invoiceTaxes(
  receipt: OrderReceipt,
  pricing: Record<string, any>,
): InvoicePdfData['taxBreakdown'] {
  if (receipt.pricing.taxNote) return undefined;
  if (receipt.pricing.taxLines.length) {
    return receipt.pricing.taxLines.map((t) => ({
      name: t.name,
      rate: '',
      amount: t.amount,
    }));
  }
  return Array.isArray(pricing.taxes)
    ? (pricing.taxes as InvoicePdfData['taxBreakdown'])
    : undefined;
}

/** Service charge and delivery fee, between the subtotal and the tax. */
function invoiceCharges(receipt: OrderReceipt): InvoicePdfData['charges'] {
  const out: { label: string; amount: number }[] = [];
  if (receipt.pricing.serviceCharge > 0)
    out.push({
      label: 'Service charge',
      amount: receipt.pricing.serviceCharge,
    });
  if (receipt.pricing.deliveryFee > 0)
    out.push({ label: 'Delivery fee', amount: receipt.pricing.deliveryFee });
  return out.length ? out : undefined;
}

/**
 * The invoice PDF and email data for an order (pure; exported so the tenant
 * offboarding e2e can prove an offboarded order still renders, compliance
 * PR-3). CQ-16: built from the same receipt as the till's tax invoice
 * (`buildOrderReceipt`), so the emailed copy carries what CGST Rule 46 asks
 * and the printed one has: the title, HSN/SAC and GST rate per line (with the
 * slab note), the taxable value and each head per rate, every tender, a food
 * business's FSSAI number, the salesperson and (retail) MRP savings. The
 * customer is their name and the last four phone digits; nothing is
 * decrypted here. An erased guest reads "Erased customer".
 */
export function buildInvoicePdfData(
  order: InvoiceOrder,
  salespeople?: readonly string[],
): InvoicePdfData {
  const receipt = buildOrderReceipt(
    order,
    order.payments,
    order.business,
    salespeople,
  );
  const pricing =
    typeof order.pricing === 'object' && order.pricing
      ? (order.pricing as Record<string, any>)
      : {};
  return {
    ...invoiceSeller(receipt),
    invoiceNumber: order.invoiceNumber || order.orderNumber,
    date: order.invoicedAt ?? order.createdAt,
    ...invoiceParties(order, receipt),
    items: invoiceItems(order, receipt),
    ...invoiceMoney(receipt, pricing),
    ...invoiceTenders(receipt),
    ...invoiceTaxNotes(receipt),
  };
}

/** The seller, (QA-F1) the registration from Settings › Tax, FSSAI and the title. */
function invoiceSeller(receipt: OrderReceipt) {
  const documentTitle = receiptDocumentTitle(receipt.order.documentKind);
  return {
    businessName: receipt.business.name,
    businessAddress: receipt.business.address,
    businessPhone: receipt.business.phone,
    gstin: receipt.business.gstin,
    ...(receipt.business.fssai && { fssai: receipt.business.fssai }),
    ...(documentTitle && { documentTitle }),
  };
}

/** The customer (an erased one reads "Erased customer") and the salesperson. */
function invoiceParties(order: InvoiceOrder, receipt: OrderReceipt) {
  const customer = receipt.order.customer;
  const { name } = maskContact(order.customerInfo) as { name?: unknown };
  const fallbackName = typeof name === 'string' && name ? name : undefined;
  const salespeople = receipt.order.salespeople ?? [];
  return {
    customerName: customer?.name ?? fallbackName,
    customerPhone: customer?.phoneLast4
      ? `******${customer.phoneLast4}`
      : undefined,
    ...(salespeople.length && { salesperson: salespeople.join(', ') }),
  };
}

/** CGST Rule 46: the taxable value and each head per GST rate. */
function invoiceGstSummary(receipt: OrderReceipt) {
  if (!receipt.pricing.gstSummary.length) return {};
  return {
    gstSummary: receipt.pricing.gstSummary.map((g) => ({
      rate: pct(g.rate),
      taxableValue: g.taxableValue,
      components: g.components.map((c) => ({
        name: `${c.name} ${pct(c.rate)}`,
        amount: c.amount,
      })),
    })),
  };
}

/** Subtotal, charges, tax, discount, total and (retail) what MRPs saved. */
function invoiceMoney(receipt: OrderReceipt, pricing: Record<string, any>) {
  const p = receipt.pricing;
  const discount =
    p.discountAmount + p.pointsDiscount || Number(pricing.discount) || 0;
  return {
    subtotal: p.subtotal || Number(pricing.subtotal) || 0,
    charges: invoiceCharges(receipt),
    taxBreakdown: invoiceTaxes(receipt, pricing),
    ...invoiceGstSummary(receipt),
    discount: discount > 0 ? discount : undefined,
    total: p.total || Number(pricing.grandTotal) || 0,
    ...(p.youSaved && { youSaved: p.youSaved }),
    currency: receipt.order.currency || 'INR',
  };
}

/** QA-F1 (RCP-2): each tender by its printed word, never the stored code. */
function invoiceTenders(receipt: OrderReceipt) {
  const tenders = receipt.payments.map((p) => ({
    label: printedPaymentMethod(p.method),
    amount: p.amount,
  }));
  const methods = [...new Set(tenders.map((t) => t.label))];
  return {
    paymentMethod: methods.length ? methods.join(' + ') : 'unpaid',
    amountPaid: receipt.totals.netPaid,
    ...(tenders.length > 1 && { tenders }),
  };
}

/** AG-03 the s.9(5) line; TAX-2 the GST inside tag prices. */
function invoiceTaxNotes(receipt: OrderReceipt) {
  const { taxNote, taxInclusive } = receipt.pricing;
  return {
    ...(taxNote && { taxNote }),
    ...(taxInclusive && {
      taxInclusive: {
        taxableValue: taxInclusive.taxableValue,
        taxIncluded: taxInclusive.taxIncluded,
      },
    }),
  };
}
