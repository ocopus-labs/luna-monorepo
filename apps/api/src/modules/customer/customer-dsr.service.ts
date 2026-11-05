import {
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import {
  decryptCustomerPii,
  eraseCustomerPii,
  guestPhoneIndexes,
  guestWalkInOrders,
  openContact,
  openText,
  redactCustomerCopies,
  redactGuestBookings,
} from 'src/lib/crypto';
import {
  auditRef,
  closeDsr,
  loadOpenGuestDsr,
  recordFulfilledDsr,
} from 'src/lib/privacy';
import {
  invoiceTermCutoff,
  readStatutoryTaxIds,
  restoreStatutoryTaxIds,
} from 'src/lib/retention';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import { parseSealedMeasurements } from 'src/lib/alterations';
import { eraseEstimateDetails, exportEstimates } from 'src/lib/estimates';
import {
  exportDuesReminders,
  revokeStatementLinks,
} from 'src/lib/receivables/dues-privacy';
import { CustomerConsentService } from './customer-consent.service';
import type { CustomerViewer } from './customer-view';

type Tx = Prisma.TransactionClient;

/** Folds case and whitespace for the typed-name erase confirmation. */
export function sameName(a: string, b: string): boolean {
  const f = (v: string) => v.trim().replace(/\s+/g, ' ').toLowerCase();
  return f(a) === f(b);
}

/** How a manager answers a guest's request (compliance PR-4). */
export interface DsrRequestContext {
  ipAddress?: string;
  userAgent?: string;
  /** The open ledger request this answers; closed by the export or erase. */
  requestId?: string;
}

/** Ledger key for the erase row (one per customer). */
export const eraseKey = (customerId: string) => `erase:${customerId}`;

/**
 * Per-business data-subject requests (customers-brief §5.2, BE-CUS-15):
 * export everything held about one customer, or crypto-erase them in place.
 * Both are manager-only and audited without PII.
 */
@Injectable()
export class CustomerDsrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: CustomerConsentService,
  ) {}

  private async load(businessId: string, customerId: string) {
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
    });
    if (!c) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer not found',
      });
    }
    if (c.status === 'merged') {
      throw new GoneException({
        code: 'CUSTOMER_MERGED',
        message: 'This customer was merged into another.',
        details: { mergedInto: c.mergedIntoId },
      });
    }
    if (c.status === 'erased') {
      throw new ConflictException({
        code: 'CUSTOMER_ERASED',
        message: 'This customer was already erased.',
      });
    }
    return c;
  }

  /**
   * The JSON the customer is entitled to: the decrypted profile, consent
   * state and history, the loyalty account and ledger, and references to
   * their orders and appointments.
   */
  async exportData(
    businessId: string,
    customerId: string,
    viewer: CustomerViewer,
    context?: DsrRequestContext,
  ) {
    const row = await this.load(businessId, customerId);
    if (context?.requestId) {
      await loadOpenGuestDsr(this.prisma, businessId, context.requestId);
    }
    const c = decryptCustomerPii(row);
    // Copies that carry no customer id, found by the phone blind index the
    // erase uses (compliance PR-2, PR-4): walk-in orders, reservations and
    // waitlist entries, in this business only.
    const indexes = await guestPhoneIndexes(
      this.prisma,
      businessId,
      customerId,
    );
    const walkIn = guestWalkInOrders(businessId, indexes);
    const [business, consent, account, orders, appointments, coupons, sends] =
      await Promise.all([
        this.prisma.business.findUnique({
          where: { id: businessId },
          select: { name: true },
        }),
        this.consents.list(businessId, customerId),
        this.prisma.loyaltyAccount.findFirst({
          where: { businessId, customerId },
          include: {
            loyaltyTier: { select: { name: true } },
            transactions: {
              orderBy: { createdAt: 'asc' },
              select: {
                type: true,
                points: true,
                balance: true,
                orderId: true,
                description: true,
                expiresAt: true,
                createdAt: true,
              },
            },
          },
        }),
        this.prisma.order.findMany({
          where: {
            businessId,
            deletedAt: null,
            ...(walkIn ? { OR: [{ customerId }, walkIn] } : { customerId }),
          },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            orderNumber: true,
            invoiceNumber: true,
            orderType: true,
            status: true,
            paymentStatus: true,
            pricing: true,
            customerId: true,
            customerInfo: true,
            deliveryAddress: true,
            feedback: true,
            createdAt: true,
          },
        }),
        this.prisma.appointment.findMany({
          where: { businessId, customerId },
          orderBy: { createdAt: 'asc' },
          select: { id: true, status: true, createdAt: true },
        }),
        // Coupon uses linked to the customer (never the keyed phone hash).
        this.prisma.couponRedemption.findMany({
          where: { businessId, customerId },
          orderBy: { createdAt: 'asc' },
          select: {
            orderId: true,
            discountAmount: true,
            releasedAt: true,
            releaseReason: true,
            createdAt: true,
            coupon: { select: { code: true } },
          },
        }),
        // Marketing send history (phase C): which campaigns, what happened.
        this.prisma.campaignRecipient.findMany({
          where: { businessId, customerId },
          orderBy: { createdAt: 'asc' },
          select: {
            status: true,
            sentAt: true,
            excludedReason: true,
            createdAt: true,
            campaign: { select: { name: true } },
          },
        }),
      ]);

    // RX-31: payments the customer made against their account (ids, dates,
    // amounts and which bills they paid; never contact details).
    const accountReceipts = await this.prisma.customerReceipt.findMany({
      where: { businessId, customerId },
      orderBy: [{ receivedOn: 'asc' }, { number: 'asc' }],
      select: {
        number: true,
        receivedOn: true,
        method: true,
        reference: true,
        note: true,
        amount: true,
        voidedAt: true,
        voidReason: true,
        allocations: { select: { orderId: true, amount: true } },
      },
    });
    // RX-48: their store credit wallet and its statement (ids and amounts),
    // with the history of any customer record merged into this one (its
    // entries stay under the merged id; the balance moved here).
    const wallet = await this.prisma.customerWallet.findFirst({
      where: { businessId, customerId },
      select: { currency: true, balance: true },
    });
    const walletOwners = [customerId];
    for (
      let hop = 0, frontier = [customerId];
      hop < 8 && frontier.length;
      hop++
    ) {
      const merged = await this.prisma.customer.findMany({
        where: { businessId, status: 'merged', mergedIntoId: { in: frontier } },
        select: { id: true },
      });
      frontier = merged
        .map((m) => m.id)
        .filter((id) => !walletOwners.includes(id));
      walletOwners.push(...frontier);
    }
    // RX-45: what they owed when the business moved to Luna (ids and
    // amounts) and how much receipts have paid of it.
    const openingBalance = await this.prisma.customerOpeningBalance.findFirst({
      where: { businessId, customerId },
      select: { amount: true, paid: true, currency: true, asOf: true },
    });
    const walletEntries = await this.prisma.walletEntry.findMany({
      where: { businessId, customerId: { in: walletOwners } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        kind: true,
        amount: true,
        balanceAfter: true,
        method: true,
        orderId: true,
        createdAt: true,
        customerId: true,
      },
    });
    // RX-49: their alteration tickets (the work, dates, measurements and
    // notes as kept; ids for the sale and the tailor).
    const alterations = await this.prisma.alterationTicket.findMany({
      where: { businessId, customerId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        ticketNumber: true,
        orderId: true,
        itemName: true,
        work: true,
        description: true,
        measurements: true,
        notes: true,
        dueDate: true,
        status: true,
        readyAt: true,
        collectedAt: true,
        cancelledAt: true,
        createdAt: true,
      },
    });

    const orderIds = orders.map((o) => o.id);
    const [
      reservations,
      waitlist,
      deliveries,
      receipts,
      visitReviews,
      dishRatings,
      deliveryRatings,
      pushDevices,
    ] = await Promise.all([
      // An empty `in` list matches nothing, so no branch per query.
      this.prisma.reservation.findMany({
        where: { businessId, phoneIndex: { in: indexes } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          customerName: true,
          customerPhone: true,
          customerEmail: true,
          partySize: true,
          reservationDate: true,
          reservationTime: true,
          status: true,
          notes: true,
          specialRequests: true,
          source: true,
          // CX11 online bookings.
          locale: true,
          startsAt: true,
          cancelledBy: true,
          cancellationReason: true,
          spamAt: true,
          createdAt: true,
        },
      }),
      this.prisma.waitlistEntry.findMany({
        where: { businessId, phoneIndex: { in: indexes } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          customerName: true,
          customerPhone: true,
          partySize: true,
          status: true,
          notes: true,
          joinedAt: true,
          seatedAt: true,
        },
      }),
      this.prisma.delivery.findMany({
        where: { businessId, orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: {
          orderId: true,
          status: true,
          customerName: true,
          customerPhone: true,
          customerAddress: true,
          notes: true,
          deliveredAt: true,
          createdAt: true,
        },
      }),
      this.prisma.receiptDelivery.findMany({
        where: { businessId, orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: {
          orderId: true,
          channel: true,
          recipient: true,
          status: true,
          sentAt: true,
        },
      }),
      // CX8: the reviews written about these orders, and the private
      // delivery ratings (thumbs and reasons, no person data).
      this.prisma.businessReview.findMany({
        // Order reviews, and (CX11) reviews of their online bookings.
        where: {
          businessId,
          OR: [
            { orderId: { in: orderIds } },
            {
              reservation: {
                is: { businessId, phoneIndex: { in: indexes } },
              },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
        select: {
          orderId: true,
          reservationId: true,
          rating: true,
          text: true,
          visibility: true,
          displayName: true,
          reply: true,
          createdAt: true,
          editedAt: true,
        },
      }),
      this.prisma.menuItemReview.findMany({
        where: { businessId, orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: {
          orderId: true,
          menuItemId: true,
          kind: true,
          rating: true,
          comment: true,
          createdAt: true,
        },
      }),
      this.prisma.deliveryFeedback.findMany({
        where: { businessId, orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: {
          orderId: true,
          thumbs: true,
          reasons: true,
          createdAt: true,
        },
      }),
      // CX10: browsers that turned on updates for these orders by the link
      // (label and dates; the sealed push address is never exported).
      this.prisma.guestPushSubscription.findMany({
        where: { businessId, orderId: { in: orderIds } },
        orderBy: { createdAt: 'asc' },
        select: {
          orderId: true,
          deviceLabel: true,
          createdAt: true,
          lastUsedAt: true,
        },
      }),
    ]);

    const summary = {
      orders: orders.length,
      reservations: reservations.length,
      waitlist: waitlist.length,
    };
    const request = await this.prisma.$transaction(async (tx) => {
      const audit = await tx.auditLog.create({
        data: {
          businessId,
          userId: viewer.userId,
          action: 'customer.data_export',
          resource: 'customer',
          resourceId: customerId,
          details: summary as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });
      return this.ledger(tx, businessId, customerId, 'access', viewer, {
        requestId: context?.requestId,
        auditId: audit.id,
      });
    });

    return {
      exportedAt: new Date().toISOString(),
      business: business?.name ?? null,
      requestReference: request?.reference ?? null,
      profile: {
        id: c.id,
        name: c.name,
        phone: c.phone,
        email: c.email ?? null,
        address: c.address ?? null,
        taxId: c.taxId ?? null,
        tags: c.tags,
        notes: c.notes ?? null,
        status: c.status,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      },
      consent,
      loyalty: account
        ? {
            points: account.points,
            lifetimePoints: account.lifetimePoints,
            tier: account.loyaltyTier?.name ?? null,
            ledger: account.transactions,
          }
        : null,
      orders: orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        invoiceNumber: o.invoiceNumber ?? null,
        orderType: o.orderType,
        status: o.status,
        paymentStatus: o.paymentStatus,
        total: roundMoney(
          Number((o.pricing as { total?: unknown } | null)?.total ?? 0),
        ),
        // Linked to the profile, or found by the phone on a walk-in order.
        linked: o.customerId === customerId,
        contact: guestContact(o.customerInfo),
        deliveryAddress: openText(o.deliveryAddress),
        feedback: o.feedback ?? null,
        createdAt: o.createdAt,
      })),
      reservations: reservations.map((r) => ({
        ...r,
        customerPhone: openText(r.customerPhone),
        customerEmail: openText(r.customerEmail),
      })),
      waitlist: waitlist.map((w) => ({
        ...w,
        customerPhone: openText(w.customerPhone),
      })),
      deliveries: deliveries.map((d) => ({
        ...d,
        customerPhone: openText(d.customerPhone),
        customerAddress: openText(d.customerAddress),
      })),
      receipts: receipts.map((r) => ({
        ...r,
        recipient: openText(r.recipient),
      })),
      visitReviews,
      dishRatings,
      deliveryRatings,
      pushDevices,
      appointments,
      couponRedemptions: coupons.map((r) => ({
        code: r.coupon.code,
        orderId: r.orderId,
        discountAmount: roundMoney(Number(r.discountAmount)),
        releasedAt: r.releasedAt,
        releaseReason: r.releaseReason,
        createdAt: r.createdAt,
      })),
      // RX-31: their credit terms on account.
      creditTerms: {
        creditLimit:
          row.creditLimit == null ? null : roundMoney(Number(row.creditLimit)),
        creditDays: row.creditDays ?? 0,
      },
      accountReceipts: accountReceipts.map((r) => ({
        number: r.number,
        receivedOn: r.receivedOn,
        method: r.method,
        reference: r.reference,
        note: r.note,
        amount: roundMoney(Number(r.amount)),
        allocations: r.allocations.map((a) => ({
          orderId: a.orderId,
          amount: roundMoney(Number(a.amount)),
        })),
        // RX-31b: a receipt voided as entered by mistake (it never counted).
        voided: r.voidedAt
          ? { at: r.voidedAt.toISOString(), reason: r.voidReason }
          : null,
      })),
      // RX-45: their opening balance from the old system, if any.
      openingBalance: openingBalance
        ? {
            currency: openingBalance.currency,
            asOf: openingBalance.asOf.toISOString().slice(0, 10),
            amount: roundMoney(Number(openingBalance.amount)),
            paid: roundMoney(Number(openingBalance.paid)),
          }
        : null,
      // RX-48: their store credit and its statement (amounts and bill ids).
      storeCredit:
        wallet || walletEntries.length
          ? {
              currency: wallet?.currency ?? null,
              balance: roundMoney(Number(wallet?.balance ?? 0)),
              entries: walletEntries.map((e) => ({
                // A line from a customer record merged into this one.
                mergedHistory: e.customerId !== customerId,
                kind: e.kind,
                amount: roundMoney(Number(e.amount)),
                balanceAfter: roundMoney(Number(e.balanceAfter)),
                method: e.method,
                orderId: e.orderId,
                createdAt: e.createdAt,
              })),
            }
          : null,
      // RX-49: alteration tickets, measurements and notes opened.
      alterations: alterations.map(alterationExportRow),
      // RX-69: dues reminders and statement links (ids, dates, amounts).
      ...(await exportDuesReminders(this.prisma, businessId, customerId)),
      // RX-70: their estimates (number, dates, lines, total, notes opened).
      ...(await exportEstimates(this.prisma, businessId, customerId)),
      marketingEmails: sends.map((r) => ({
        campaign: r.campaign.name,
        status: r.status,
        sentAt: r.sentAt,
        excludedReason: r.excludedReason,
        createdAt: r.createdAt,
      })),
    };
  }

  /**
   * Crypto-erase in place (D11): PII nulled or redacted on the customer row
   * and on the copies orders, payments, deliveries and receipts made of it;
   * consent withdrawn (events kept as proof); loyalty balance zeroed with an
   * `erase` row. Orders keep `customer_id`, totals and GST fields.
   */
  async erase(
    businessId: string,
    customerId: string,
    confirmName: string,
    viewer: CustomerViewer,
    context?: DsrRequestContext,
    now: Date = new Date(),
  ) {
    const row = await this.load(businessId, customerId);
    if (!sameName(row.name, confirmName)) {
      throw new UnprocessableEntityException({
        code: 'ERASE_CONFIRMATION_MISMATCH',
        message: "Type the customer's name exactly to confirm.",
      });
    }
    if (context?.requestId) {
      await loadOpenGuestDsr(this.prisma, businessId, context.requestId);
    }
    const invoiceCutoff = invoiceTermCutoff(now);

    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "customers" WHERE "id" = ${customerId} AND "business_id" = ${businessId} FOR UPDATE`;
        const withdrawn = await this.consents.withdrawAllForErase(
          tx,
          businessId,
          customerId,
          viewer,
        );
        const pointsZeroed = await this.zeroLoyalty(
          tx,
          businessId,
          customerId,
          viewer,
        );
        // CGST Rule 46 (compliance PR-3, PR-4): an issued, uncancelled
        // invoice inside its term that is ₹50,000+ B2C or to a GST-registered
        // buyer keeps the recipient's name, address and GSTIN; the phone,
        // email and everything else go. Read before the erase nulls them.
        const scope = { businessId, customerIds: [customerId] };
        const keepTaxIds = await readStatutoryTaxIds(tx, scope, invoiceCutoff);
        const { statutoryKept = 0, ...copies } = await redactCustomerCopies(
          tx,
          scope,
          { keepStatutory: { invoiceCutoff } },
        );
        // Feedback the guest wrote is theirs too: on linked orders and on
        // walk-in orders carrying their phone index (read before the erase).
        const walkIn = guestWalkInOrders(
          businessId,
          await guestPhoneIndexes(tx, businessId, customerId),
        );
        await tx.order.updateMany({
          where: {
            businessId,
            ...(walkIn ? { OR: [{ customerId }, walkIn] } : { customerId }),
            NOT: { feedback: { equals: Prisma.AnyNull } },
          },
          data: { feedback: Prisma.DbNull },
        });
        // CX8: the same orders' reviews: the guest's words and shown name go
        // (stars stay, unlinked from any person), dish comments go, and the
        // private delivery ratings are deleted.
        const reviewedOrderIds = (
          await tx.order.findMany({
            where: {
              businessId,
              ...(walkIn ? { OR: [{ customerId }, walkIn] } : { customerId }),
            },
            select: { id: true },
          })
        ).map((o) => o.id);
        const reviewed = {
          businessId,
          orderId: { in: reviewedOrderIds },
        };
        await tx.businessReview.updateMany({
          where: reviewed,
          data: { text: null, displayName: null, endCustomerId: null },
        });
        await tx.menuItemReview.updateMany({
          where: { ...reviewed, comment: { not: null } },
          data: { comment: null },
        });
        await tx.deliveryFeedback.deleteMany({ where: reviewed });
        // CX10: browsers that followed these orders by their links.
        await tx.guestPushSubscription.deleteMany({ where: reviewed });
        // Reservations and waitlist entries hold no customer id: matched by
        // the phone blind index, before eraseCustomerPii nulls it (PR-2).
        const bookings = await redactGuestBookings(tx, {
          businessId,
          customerIds: [customerId],
        });
        // The keyed phone hash on coupon uses would still link the person,
        // and a manager's free-text adjust reason may name them.
        await tx.couponRedemption.updateMany({
          where: { businessId, customerId },
          data: { customerKey: null },
        });
        // The provider message id points at the mail provider's logs (which
        // hold the address); drop the link. Rows keep ids and outcomes only.
        await tx.campaignRecipient.updateMany({
          where: { businessId, customerId },
          data: { providerMessageId: null },
        });
        await tx.loyaltyTransaction.updateMany({
          where: {
            businessId,
            type: 'adjust',
            account: { customerId },
          },
          data: { description: 'Adjusted' },
        });
        // RX-31: a receipt's free-text note may name them; the receipt itself
        // (amount, method, reference, allocations) is an accounting record.
        await tx.customerReceipt.updateMany({
          where: { businessId, customerId },
          data: { note: null },
        });
        // RX-31b: a void's reason is free text too (required while voided,
        // so it is replaced, never emptied).
        await tx.customerReceipt.updateMany({
          where: { businessId, customerId, voidedAt: { not: null } },
          data: { voidReason: 'Removed on erasure' },
        });
        // RX-49: their measurements and the notes on their alteration
        // tickets go; the ticket (work, dates, the sale) stays with the sale.
        await tx.alterationTicket.updateMany({
          where: { businessId, customerId },
          data: {
            measurements: null,
            notes: null,
            description: null,
            notifyCustomer: false,
          },
        });
        // RX-69: their statement links stop answering.
        await revokeStatementLinks(tx, { businessId, customerId }, 'erased');
        // RX-70: the notes on their estimates and the estimates' links go.
        await eraseEstimateDetails(tx, { businessId, customerId });
        await eraseCustomerPii(
          tx,
          { businessId, customerIds: [customerId] },
          viewer.userId,
        );
        await restoreStatutoryTaxIds(tx, keepTaxIds);
        // The end-customer account (customer-auth) is the person's own; the
        // link goes so their next order doesn't re-attach this record.
        await tx.customer.update({
          where: { id: customerId, businessId },
          data: { endCustomerId: null },
        });
        // RX-48: store credit the business still owes stays on the books
        // (kept by id); the erase row records the amount, never the person.
        const owed = await tx.customerWallet.findFirst({
          where: { businessId, customerId },
          select: { balance: true },
        });
        const summary = {
          ...(owed &&
            Number(owed.balance) > 0 && {
              storeCreditOutstanding: roundMoney(Number(owed.balance)),
            }),
          consentsWithdrawn: withdrawn,
          pointsZeroed,
          ...copies,
          ...bookings,
          statutoryInvoicesKept: statutoryKept,
          gstinsKept: keepTaxIds.length,
        };
        const audit = await tx.auditLog.create({
          data: {
            businessId,
            userId: viewer.userId,
            action: 'customer.erase',
            resource: 'customer',
            resourceId: customerId,
            details: summary as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
        const request = await this.ledger(
          tx,
          businessId,
          customerId,
          'erasure',
          viewer,
          {
            requestId: context?.requestId,
            auditId: audit.id,
            partial: statutoryKept > 0 || keepTaxIds.length > 0,
          },
        );
        return { ...summary, requestReference: request?.reference ?? null };
      },
      { timeout: 30_000 },
    );
    return { erased: true, customerId, ...result };
  }

  /**
   * The ledger row for a guest export or erase (compliance PR-4): closes the
   * open request the manager is answering, or records one answered on the
   * spot (the guest asked at the counter).
   */
  private async ledger(
    tx: Tx,
    businessId: string,
    customerId: string,
    kind: 'access' | 'erasure',
    viewer: CustomerViewer,
    opts: { requestId?: string; auditId: string; partial?: boolean },
  ) {
    const resolution = opts.partial ? 'partially_fulfilled' : 'fulfilled';
    const ref = auditRef('audit_logs', opts.auditId);
    if (opts.requestId) {
      // The request's subject becomes this customer (a public request
      // arrives unidentified).
      await tx.dataSubjectRequest.updateMany({
        where: {
          id: opts.requestId,
          businessId,
          status: { in: ['open', 'in_progress'] },
        },
        data: { subjectKind: 'guest', subjectId: customerId },
      });
      const closed = await closeDsr(
        tx,
        opts.requestId,
        {
          status: 'completed',
          resolution,
          handledBy: viewer.userId,
          auditRef: ref,
        },
        { businessId },
      );
      // Closed by someone else meanwhile: undo the export or erase.
      if (!closed) {
        throw new NotFoundException({
          code: 'PRIVACY_REQUEST_NOT_FOUND',
          message: 'That privacy request was closed meanwhile',
        });
      }
      return closed;
    }
    return recordFulfilledDsr(tx, {
      subjectKind: 'guest',
      subjectId: customerId,
      businessId,
      kind,
      channel: 'admin',
      handledBy: viewer.userId,
      resolution,
      auditRef: ref,
    });
  }

  private async zeroLoyalty(
    tx: Tx,
    businessId: string,
    customerId: string,
    viewer: CustomerViewer,
  ): Promise<number> {
    const account = await tx.loyaltyAccount.findFirst({
      where: { businessId, customerId },
      select: { id: true },
    });
    if (!account) return 0;
    await tx.$queryRaw`SELECT "id" FROM "loyalty_accounts" WHERE "id" = ${account.id} FOR UPDATE`;
    const now = await tx.loyaltyAccount.findUniqueOrThrow({
      where: { id: account.id },
    });
    if (now.points > 0) {
      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: now.id,
          businessId,
          sourceType: 'erase',
          type: 'erase',
          points: -now.points,
          balance: 0,
          idempotencyKey: eraseKey(customerId),
          description: 'Customer erased',
          createdBy: viewer.userId,
        },
      });
      await tx.loyaltyAccount.update({
        where: { id: now.id },
        data: { points: 0 },
      });
    }
    return now.points;
  }

  /**
   * Redact the copies other tables made of these customers' contact details
   * (BE-CUS-15, -18): order `customer_info` / `delivery_address`, payment
   * `customer_info`, delivery contact fields and receipt-delivery recipients.
   * Shared with the owner and end-customer erasure paths.
   */
  async redactCopies(
    tx: Tx,
    businessId: string,
    customerIds: string[],
  ): Promise<{
    orders: number;
    payments: number;
    deliveries: number;
    receipts: number;
  }> {
    return redactCustomerCopies(tx, { businessId, customerIds });
  }
}

/** A guest's contact as an order copy recorded it, opened (index dropped). */
function guestContact(info: unknown): Record<string, unknown> | null {
  const opened = openContact(info);
  if (!opened || typeof opened !== 'object' || Array.isArray(opened)) {
    return null;
  }
  const rest = { ...(opened as Record<string, unknown>) };
  delete rest.phoneIndex;
  return rest;
}

/** RX-49: one alteration ticket in the guest export, measurements and notes opened. */
function alterationExportRow(a: {
  ticketNumber: number;
  orderId: string;
  itemName: string;
  work: string[];
  description: string | null;
  measurements: string | null;
  notes: string | null;
  dueDate: Date;
  status: string;
  readyAt: Date | null;
  collectedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
}) {
  return {
    ticketNumber: a.ticketNumber,
    orderId: a.orderId,
    item: a.itemName,
    work: a.work,
    description: a.description,
    measurements: parseSealedMeasurements(a.measurements),
    notes: openText(a.notes),
    dueDate: a.dueDate.toISOString().slice(0, 10),
    status: a.status,
    readyAt: a.readyAt,
    collectedAt: a.collectedAt,
    cancelledAt: a.cancelledAt,
    createdAt: a.createdAt,
  };
}
