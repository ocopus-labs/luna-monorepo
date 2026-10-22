import type { Prisma } from '@prisma/client';

/**
 * Platform audit rows (platform-admin brief §8, BE-PA-01). Written in the same
 * transaction as the action they record. `before`/`after` must be PII-free:
 * ids, statuses, plan slugs, counts, field names — never emails, phones,
 * names or addresses (mask them, or record that the field changed).
 */
export type AuditValue = string | number | boolean | null | string[];
export type AuditRecord = Record<string, AuditValue>;

export interface PlatformAuditEntry {
  actorUserId: string | null;
  action: string;
  targetType:
    | 'user'
    | 'business'
    | 'subscription'
    | 'plan'
    | 'webhook_event'
    | 'platform_settings'
    | 'session'
    | 'impersonation'
    | 'order'
    | 'billing_drift'
    | 'announcement'
    | 'ai_provider'
    | 'ai_model'
    | 'platform_invoice'
    // A personal device (TAURI-03): it belongs to a user, not a business.
    | 'device'
    // The breach register (compliance PR-6).
    | 'security_incident'
    // A data-subject request in the ledger (compliance PR-4).
    | 'privacy_request'
    // A sub-processor change announced to owners (compliance PR-5).
    | 'subprocessor'
    // A storefront account refused for age (compliance PR-5).
    | 'end_customer'
    // A hidden guest review a platform admin restored (CX8).
    | 'review';
  targetId?: string | null;
  restaurantId?: string | null;
  reason?: string | null;
  before?: AuditRecord | null;
  after?: AuditRecord | null;
  impersonationSessionId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export interface AuditRequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export type PlatformAuditTx = {
  platformAuditLog: Pick<
    Prisma.TransactionClient['platformAuditLog'],
    'create'
  >;
};

export async function writePlatformAudit(
  tx: PlatformAuditTx,
  entry: PlatformAuditEntry,
): Promise<void> {
  await tx.platformAuditLog.create({
    data: {
      actorUserId: entry.actorUserId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      restaurantId: entry.restaurantId ?? null,
      reason: entry.reason ? entry.reason.slice(0, 500) : null,
      before: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
      after: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined,
      impersonationSessionId: entry.impersonationSessionId ?? null,
      ip: entry.ip ?? null,
      userAgent: entry.userAgent ? entry.userAgent.slice(0, 500) : null,
    },
  });
}
