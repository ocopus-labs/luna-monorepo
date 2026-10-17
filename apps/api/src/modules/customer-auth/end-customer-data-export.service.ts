import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../../lib/tenant';
import { decryptCustomerPii } from '../../lib/crypto';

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
      const orders = customerIds.length
        ? await this.prisma.order.findMany({
            where: { customerId: { in: customerIds } },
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
          })
        : [];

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

      this.logger.log(
        `Generated data export for end-customer ${endCustomerId}`,
      );

      return {
        exportedAt: new Date().toISOString(),
        profile: ec,
        sessions: { count: sessions.length, records: sessions },
        addresses: { count: addresses.length, records: addresses },
        businessProfiles: {
          count: profiles.length,
          records: profiles.map((p) => decryptCustomerPii(p)),
        },
        orders: { count: orders.length, records: orders },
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
