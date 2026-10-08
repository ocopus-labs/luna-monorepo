import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';

@Injectable()
export class DataExportService {
  private readonly logger = new Logger(DataExportService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Generate a comprehensive data export for a user (GDPR Article 20).
   * Returns a JSON object containing all user data across the platform.
   */
  async generateExport(userId: string): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        preferences: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) throw new NotFoundException('User not found');

    // Business memberships
    const memberships = await this.prisma.businessUser.findMany({
      where: { userId },
      select: {
        role: true,
        status: true,
        joinedAt: true,
        restaurant: { select: { id: true, name: true, type: true } },
      },
    });

    // Orders created by this user
    const orders = await this.prisma.order.findMany({
      where: { staffId: userId },
      select: {
        id: true,
        orderNumber: true,
        orderType: true,
        status: true,
        items: true,
        pricing: true,
        createdAt: true,
      },
      take: 10000,
    });

    // Payments processed by this user
    const payments = await this.prisma.payment.findMany({
      where: { processedBy: userId },
      select: {
        id: true,
        method: true,
        amount: true,
        status: true,
        createdAt: true,
      },
      take: 10000,
    });

    // Loyalty accounts (from businesses where user is a customer)
    const loyalty = await this.prisma.loyaltyAccount.findMany({
      where: {
        customer: { createdBy: userId },
      },
      select: {
        points: true,
        lifetimePoints: true,
        tier: true,
      },
    });

    // Audit trail (user's own actions)
    const auditLogs = await this.prisma.auditLog.findMany({
      where: { userId },
      select: {
        action: true,
        resource: true,
        resourceId: true,
        createdAt: true,
      },
      take: 10000,
      orderBy: { createdAt: 'desc' },
    });

    // Team invitations to this address (BE-TEAM-06).
    const teamInvitations = await this.prisma.teamInvitation.findMany({
      where: {
        OR: [
          { email: user.email.trim().toLowerCase() },
          { acceptedByUserId: userId },
        ],
      },
      select: {
        role: true,
        status: true,
        message: true,
        sentAt: true,
        expiresAt: true,
        acceptedAt: true,
        restaurant: { select: { id: true, name: true } },
      },
      take: 1000,
      orderBy: { sentAt: 'desc' },
    });

    this.logger.log(`Generated data export for user ${userId}`);

    return {
      exportedAt: new Date().toISOString(),
      profile: user,
      businessMemberships: memberships,
      teamInvitations,
      orders: { count: orders.length, records: orders },
      payments: { count: payments.length, records: payments },
      loyalty,
      auditTrail: { count: auditLogs.length, records: auditLogs },
    };
  }
}
