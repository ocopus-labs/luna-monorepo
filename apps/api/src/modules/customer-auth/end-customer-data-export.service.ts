import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../../lib/tenant';
import { decryptCustomerPii, decryptField } from '../../lib/crypto';
import { recordFulfilledDsr, truncateIp } from '../../lib/privacy';

/**
 * GDPR data portability (Article 20) for end-customer accounts. Returns a single
 * JSON package of everything the platform holds about the account: profile,
 * active sessions (metadata only — never tokens), per-business profiles with
 * loyalty, and order history.
 *
 * The account spans multiple businesses, so aggregation runs inside the
 * cross-tenant escape hatch.
 */
@Injectable()
export class EndCustomerDataExportService {
  private readonly logger = new Logger(EndCustomerDataExportService.name);

  constructor(private readonly prisma: PrismaService) {}

  async generateExport(
    endCustomerId: string,
  ): Promise<Record<string, unknown>> {
    return TenantContext.runCrossTenant(async () => {
      const ec = await this.prisma.endCustomer.findUnique({
        where: { id: endCustomerId },
        select: {
          id: true,
          email: true,
          name: true,
          phoneNumber: true,
          emailVerified: true,
          phoneNumberVerified: true,
          marketingOptIn: true,
          // The notice accepted and the 18+ declaration (compliance PR-5).
          ageConfirmedAt: true,
          noticeVersion: true,
          // CX10: the notification switches (only the ones turned off).
          notifyPrefs: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      if (!ec) throw new NotFoundException('End-customer not found');

      // Session metadata only — tokens are secrets and must never be exported.
      const sessions = await this.prisma.endCustomerSession.findMany({
        where: { endCustomerId },
        select: {
          createdAt: true,
          expiresAt: true,
          ipAddress: true,
          userAgent: true,
        },
      });

      // Per-business Customer profiles (their own data) with loyalty.
      const profiles = await this.prisma.customer.findMany({
        where: { endCustomerId },
        select: {
          id: true,
          restaurantId: true,
          restaurant: { select: { name: true, slug: true } },
          // The profile's own contact details, decrypted below (BE-CUS-30).
          name: true,
          phone: true,
          email: true,
          address: true,
          taxId: true,
          status: true,
          createdAt: true,
          loyaltyAccount: {
            select: {
              points: true,
              lifetimePoints: true,
              loyaltyTier: { select: { name: true } },
            },
          },
          consents: {
            select: {
              channel: true,
              purpose: true,
              state: true,
              source: true,
              updatedAt: true,
            },
          },
        },
      });
      const addresses = await this.prisma.endCustomerAddress.findMany({
        where: { endCustomerId },
      });

      const customerIds = profiles.map((p) => p.id);
      // Their profiles' orders and every order the account placed itself
      // (QA-6 P1-3, `orders.end_customer_id`).
      const orders = await this.prisma.order.findMany({
        where: customerIds.length
          ? {
              OR: [{ customerId: { in: customerIds } }, { endCustomerId }],
            }
          : { endCustomerId },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentStatus: true,
          orderChannel: true,
          items: true,
          pricing: true,
          restaurantId: true,
          createdAt: true,
        },
        take: 10000,
        orderBy: { createdAt: 'desc' },
      });

      // Coupon uses made signed in (never the keyed phone hash).
      const couponUses = await this.prisma.couponRedemption.findMany({
        where: { endCustomerId },
        select: {
          restaurantId: true,
          orderId: true,
          discountAmount: true,
          releasedAt: true,
          releaseReason: true,
          createdAt: true,
          coupon: { select: { code: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 10000,
      });

      // Reviews they wrote of dishes (compliance PR-4).
      const reviews = await this.prisma.menuItemReview.findMany({
        where: { endCustomerId },
        select: {
          restaurantId: true,
          menuItemId: true,
          orderId: true,
          rating: true,
          comment: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 10000,
      });

      // CX8: their visit reviews (text, stars, the name they showed, the
      // owner's reply) and the private delivery ratings on their orders
      // (thumbs and reasons only: no person data, exported by order).
      const orderIds = orders.map((o) => o.id);
      const visitReviews = await this.prisma.businessReview.findMany({
        // Their account's reviews, and any on their profiles' orders.
        where: orderIds.length
          ? { OR: [{ endCustomerId }, { orderId: { in: orderIds } }] }
          : { endCustomerId },
        select: {
          restaurantId: true,
          orderId: true,
          reservationId: true,
          rating: true,
          text: true,
          visibility: true,
          displayName: true,
          reply: true,
          repliedAt: true,
          hiddenAt: true,
          hiddenReason: true,
          createdAt: true,
          editedAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 10000,
      });
      const deliveryRatings = orderIds.length
        ? await this.prisma.deliveryFeedback.findMany({
            where: { orderId: { in: orderIds } },
            select: {
              restaurantId: true,
              orderId: true,
              thumbs: true,
              reasons: true,
              createdAt: true,
            },
            orderBy: { createdAt: 'desc' },
            take: 10000,
          })
        : [];

      // CX10: the browsers with updates on. The address itself is a sealed
      // bearer credential for the push service: its existence, label and
      // dates are exported, never the endpoint or keys.
      const pushDevices = await this.prisma.guestPushSubscription.findMany({
        where: orderIds.length
          ? { OR: [{ endCustomerId }, { orderId: { in: orderIds } }] }
          : { endCustomerId },
        select: {
          id: true,
          orderId: true,
          restaurantId: true,
          deviceLabel: true,
          locale: true,
          createdAt: true,
          lastUsedAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      });

      // CX11: the tables this account booked online (the phone on them is
      // the account's own verified number; the tracker token and device
      // hash are credentials/abuse hashes and stay out).
      const bookingRows = await this.prisma.reservation.findMany({
        where: { endCustomerId, source: 'online' },
        select: {
          id: true,
          restaurantId: true,
          customerName: true,
          customerPhone: true,
          partySize: true,
          reservationDate: true,
          reservationTime: true,
          status: true,
          specialRequests: true,
          notes: true,
          locale: true,
          cancelledBy: true,
          cancellationReason: true,
          spamAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 10000,
      });
      const bookings = bookingRows.map((b) => ({
        ...b,
        customerPhone: b.customerPhone ? decryptField(b.customerPhone) : null,
      }));

      // The ledger (compliance PR-4): answered on the spot.
      const request = await recordFulfilledDsr(this.prisma, {
        subjectKind: 'end_customer',
        subjectId: endCustomerId,
        kind: 'access',
        channel: 'self_service',
      });
      this.logger.log(`Generated data export for an end-customer`);

      return {
        exportedAt: new Date().toISOString(),
        requestReference: request.reference,
        profile: ec,
        // The network only, never the full address (compliance PR-4).
        sessions: {
          count: sessions.length,
          records: sessions.map((x) => ({
            ...x,
            ipAddress: truncateIp(x.ipAddress),
          })),
        },
        addresses: { count: addresses.length, records: addresses },
        businessProfiles: {
          count: profiles.length,
          records: profiles.map((p) => decryptCustomerPii(p)),
        },
        orders: { count: orders.length, records: orders },
        reviews: { count: reviews.length, records: reviews },
        visitReviews: { count: visitReviews.length, records: visitReviews },
        deliveryRatings: {
          count: deliveryRatings.length,
          records: deliveryRatings,
        },
        pushDevices: { count: pushDevices.length, records: pushDevices },
        bookings: { count: bookings.length, records: bookings },
        couponRedemptions: {
          count: couponUses.length,
          records: couponUses.map((r) => ({
            restaurantId: r.restaurantId,
            code: r.coupon.code,
            orderId: r.orderId,
            discountAmount: Number(r.discountAmount),
            releasedAt: r.releasedAt,
            releaseReason: r.releaseReason,
            createdAt: r.createdAt,
          })),
        },
      };
    });
  }
}
