import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { writePlatformAudit, type PlatformAuditEntry } from 'src/lib/billing';
import { redactAuditDetails } from 'src/lib/common/utils/audit-redaction.util';

export interface AuditContext {
  ipAddress?: string;
  userAgent?: string;
}

const PII_KEYS = /email|phone|name|address|gstin|tax|pan|ip/i;
const TARGET_TYPES: ReadonlySet<string> = new Set([
  'user',
  'business',
  'subscription',
  'plan',
  'webhook_event',
  'platform_settings',
  'session',
  'impersonation',
]);

/**
 * Detail values that can go into a platform row: scalars only, and never a
 * key that names personal data (the platform table is PII-free, §8).
 */
function flatten(details: Record<string, unknown>) {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(details)) {
    if (PII_KEYS.test(key)) continue;
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value as string | number | boolean | null;
    }
  }
  return out;
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * A tenant audit row, or — for an action with no business — a platform
   * audit row. It used to return early without a business, so every
   * platform-level action was silently unaudited (BE-PA-01). Callers must not
   * pass PII in `details` for business-less actions: the platform row keeps
   * scalar values only.
   */
  async create(
    restaurantId: string | null,
    userId: string | null,
    action: string,
    resource: string,
    resourceId: string | null,
    details: Record<string, unknown>,
    context?: AuditContext,
  ): Promise<void> {
    if (!restaurantId) {
      this.logger.debug(`Platform audit: ${action} on ${resource}`);
      await writePlatformAudit(this.prisma, {
        actorUserId: userId,
        action,
        targetType: (TARGET_TYPES.has(resource)
          ? resource
          : 'platform_settings') as PlatformAuditEntry['targetType'],
        targetId: resourceId,
        after: flatten(details),
        ip: context?.ipAddress ?? null,
        userAgent: context?.userAgent ?? null,
      });
      return;
    }

    await this.prisma.auditLog.create({
      data: {
        restaurantId,
        userId,
        action,
        resource,
        resourceId,
        // The Prisma extension redacts too; done here as well so the rule
        // holds for a client built without it (tests, scripts).
        details: redactAuditDetails(details) as object,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
  }
}
