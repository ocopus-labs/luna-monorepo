import {
  BadGatewayException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { registeredGstinOf } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { MailService } from 'src/modules/mail';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  PurchaseOrderService,
  type PurchaseActor,
} from './purchase-order.service';
import {
  addressLinesOf,
  purchaseOrderPdfDoc,
  type PurchaseOrderPdfParty,
} from './purchase-order-pdf';

/** A PO the supplier may be sent: it has gone to them. */
const SHAREABLE = new Set(['sent', 'partially_received', 'received']);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The PO PDF and sharing it with the supplier (RX-03). The PDF is for cost
 * roles only (the controller's roles; it prints prices); the email goes to
 * the supplier's address on file unless another is given, through the
 * shared `MailService` (`MAIL_DELIVERY=off` suppresses it in tests). WhatsApp
 * is the device's share sheet with this PDF (web), so nothing is sent from
 * here. The supplier's bank details are never on the PDF.
 */
@Injectable()
export class PurchaseOrderShareService {
  private readonly logger = new Logger(PurchaseOrderShareService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: PurchaseOrderService,
    private readonly pdf: PdfService,
    private readonly mail: MailService,
  ) {}

  /** The PDF bytes and a file name (`PO-0012.pdf`). */
  async pdfFor(
    businessId: string,
    poId: string,
  ): Promise<{
    buffer: Buffer;
    filename: string;
    supplierEmail: string | null;
  }> {
    const po = await this.orders.findById(businessId, poId, true);
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true, address: true, settings: true, currency: true },
    });
    const supplier = po.supplier
      ? await this.prisma.supplier.findFirst({
          where: { id: po.supplier.id, businessId },
          select: {
            name: true,
            address: true,
            city: true,
            pincode: true,
            taxId: true,
            stateCode: true,
            phone: true,
            email: true,
          },
        })
      : null;
    if (!business) throw new NotFoundException('Business not found');
    const gstin = registeredGstinOf(business.settings);
    const buyer: PurchaseOrderPdfParty = {
      name: business.name,
      addressLines: addressLinesOf(business.address),
      gstin,
      stateCode: po.placeOfSupply ?? (gstin ? gstin.slice(0, 2) : null),
    };
    const seller: PurchaseOrderPdfParty | null = supplier
      ? {
          name: supplier.name,
          addressLines: [
            supplier.address ?? '',
            [supplier.city, supplier.pincode].filter(Boolean).join(' '),
          ].filter((l) => l.trim()),
          gstin: supplier.taxId ?? null,
          stateCode: supplier.stateCode ?? null,
          phone: supplier.phone ?? null,
          email: supplier.email ?? null,
        }
      : null;
    const buffer = await this.pdf.render(
      purchaseOrderPdfDoc({
        po,
        buyer,
        supplier: seller,
        currency: business.currency || 'INR',
        renderedAt: new Date(po.updatedAt),
      }),
    );
    return {
      buffer,
      filename: `${po.orderNumber}.pdf`,
      supplierEmail: supplier?.email ?? null,
    };
  }

  /**
   * Email the PDF to the supplier. Only a PO that has gone to them (sent,
   * partly received, received). An audit row records it with the address
   * masked.
   */
  async email(
    businessId: string,
    poId: string,
    input: { to?: string; message?: string },
    actor: PurchaseActor,
  ): Promise<{ sentTo: string }> {
    const po = await this.orders.findById(businessId, poId, true);
    if (!SHAREABLE.has(po.status)) {
      throw new ConflictException({
        code: 'PO_NOT_SHAREABLE',
        message:
          po.status === 'pending_approval'
            ? 'An owner has to approve this purchase order before it goes to the supplier.'
            : 'Send this purchase order before sharing it with the supplier.',
        details: { status: po.status },
      });
    }
    const { buffer, filename, supplierEmail } = await this.pdfFor(
      businessId,
      poId,
    );
    const to = input.to?.trim() || supplierEmail;
    if (!to) {
      throw new UnprocessableEntityException({
        code: 'PO_EMAIL_REQUIRED',
        message: 'This supplier has no email. Enter one to send it to.',
        details: { field: 'to' },
      });
    }
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true },
    });
    const from = business?.name ?? 'Your customer';
    const note = input.message?.trim();
    try {
      await this.mail.send({
        to,
        fromName: from,
        subject: `Purchase order ${po.orderNumber} from ${from}`,
        text: `${note ? `${note}\n\n` : ''}Please find purchase order ${po.orderNumber} attached. Quote the PO number on your invoice.\n\n${from}`,
        html: `${note ? `<p>${escapeHtml(note)}</p>` : ''}<p>Please find purchase order <strong>${escapeHtml(po.orderNumber)}</strong> attached. Quote the PO number on your invoice.</p><p>${escapeHtml(from)}</p>`,
        attachments: [
          { filename, content: buffer, contentType: 'application/pdf' },
        ],
      });
    } catch (err) {
      this.logger.warn(
        `PO ${po.orderNumber} email failed: ${err instanceof Error ? err.name : 'error'}`,
      );
      throw new BadGatewayException({
        code: 'PO_EMAIL_FAILED',
        message:
          'The email couldn’t be sent just now. Try again, or download the PDF and send it yourself.',
      });
    }
    const masked = maskEmail(to);
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'UPDATE',
        resource: 'purchase_order',
        resourceId: poId,
        details: {
          action: 'email_supplier',
          orderNumber: po.orderNumber,
          supplierId: po.supplier?.id ?? null,
          toSupplierOnFile: !input.to?.trim(),
          withNote: !!note,
        } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return { sentTo: masked };
  }
}
