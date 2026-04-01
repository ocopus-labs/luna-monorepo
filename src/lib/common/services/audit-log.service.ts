import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface AuditContext {
  ipAddress?: string;
  userAgent?: string;
}

@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    restaurantId: string | null,
    userId: string | null,
    action: string,
    resource: string,
    resourceId: string | null,
    details: Record<string, unknown>,
    context?: AuditContext,
  ): Promise<void> {
    // Skip audit log for platform-level actions without a business
    if (!restaurantId) return;

    await this.prisma.auditLog.create({
      data: {
        restaurantId,
        userId,
        action,
        resource,
        resourceId,
        details: details as object,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
  }
}
