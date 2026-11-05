import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RETENTION_SWEEPS, type RetentionSweepId } from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import { TenantContext } from 'src/lib/tenant';
import { PrismaService } from 'src/modules/prisma';
import { BusinessOffboardingService } from './business-offboarding.service';
import { InactiveGuestService } from './inactive-guest.service';
import {
  DEFAULT_SWEEP_OPTIONS,
  retentionMode,
  retentionOnly,
  type SweepOptions,
  type SweepResult,
} from './retention.config';
import {
  sweepAuditLogs,
  sweepBookingContacts,
  sweepConsentRecords,
  sweepDeliveryContacts,
  sweepDeliveryFeedback,
  sweepDepartedRecipients,
  sweepGuestPush,
  sweepBookingTrackers,
  sweepCatalogLeftovers,
  sweepAlterationDetails,
  sweepEstimateDetails,
  sweepStatementLinks,
  sweepGuestReviews,
  sweepNotificationLogs,
  sweepOrderGuestContacts,
  sweepReceiptRecipients,
  sweepStaffSessions,
} from './retention-sweeps';

export interface RetentionRunOptions extends Partial<SweepOptions> {
  /** Only these sweeps (default: all, or `RETENTION_ONLY`). */
  only?: readonly RetentionSweepId[];
}

/**
 * The retention engine (compliance PR-3): one daily run of every sweep in
 * `RETENTION_SWEEPS`, each enforcing a row of `RETENTION_POLICY` from
 * `@ocopus/domain` (the same table the privacy page renders).
 *
 * Off unless `RETENTION_ENABLE=on` (or `dry-run`): see `retention.config.ts`.
 * The run holds one `CronLock`, each sweep is batched, and each logs one line
 * of counts (never an id of a person, a name, a phone or an address). A
 * failing sweep is logged by its code and the run carries on.
 */
@Injectable()
export class RetentionService implements OnModuleInit {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inactiveGuests: InactiveGuestService,
    private readonly offboarding: BusinessOffboardingService,
  ) {}

  onModuleInit(): void {
    const mode = retentionMode();
    if (mode === 'off' && process.env.NODE_ENV === 'production') {
      this.logger.warn(
        'Retention sweeps are OFF (RETENTION_ENABLE unset). Set RETENTION_ENABLE=on in production once the deployment is verified.',
      );
    } else if (mode !== 'off') {
      this.logger.log(`Retention sweeps: ${mode}`);
    }
  }

  // 04:05, after the 3 AM jobs.
  @Cron('5 4 * * *')
  @CronLock('retention:sweeps', { ttlMs: 30 * 60 * 1000 })
  async scheduled(): Promise<SweepResult[] | null> {
    const mode = retentionMode();
    if (mode === 'off') return null;
    const only = retentionOnly();
    return this.run(new Date(), {
      dryRun: mode === 'dry-run',
      ...(only && { only: [...only] }),
    });
  }

  /** Run the sweeps now. Tests and the scheduled run call this. */
  async run(
    now: Date,
    options: RetentionRunOptions = {},
  ): Promise<SweepResult[]> {
    const opts: SweepOptions = {
      dryRun: options.dryRun ?? DEFAULT_SWEEP_OPTIONS.dryRun,
      batchSize: options.batchSize ?? DEFAULT_SWEEP_OPTIONS.batchSize,
      maxBatches: options.maxBatches ?? DEFAULT_SWEEP_OPTIONS.maxBatches,
    };
    const selected = new Set(options.only ?? RETENTION_SWEEPS);
    const results: SweepResult[] = [];
    await TenantContext.runCrossTenant(async () => {
      for (const id of RETENTION_SWEEPS) {
        if (!selected.has(id)) continue;
        try {
          const r = await this.sweep(id, now, opts);
          results.push(r);
          this.logger.log(describe(r));
        } catch (err) {
          this.logger.error(`Retention ${id} failed: ${(err as Error).name}`);
        }
      }
    });
    return results;
  }

  sweep(
    id: RetentionSweepId,
    now: Date,
    opts: SweepOptions,
  ): Promise<SweepResult> {
    const db = this.prisma;
    switch (id) {
      case 'staff-sessions':
        return sweepStaffSessions(db, now, opts);
      case 'notification-logs':
        return sweepNotificationLogs(db, now, opts);
      case 'receipt-recipients':
        return sweepReceiptRecipients(db, now, opts);
      case 'delivery-contacts':
        return sweepDeliveryContacts(db, now, opts);
      case 'booking-contacts':
        return sweepBookingContacts(db, now, opts);
      case 'order-guest-contacts':
        return sweepOrderGuestContacts(db, now, opts);
      case 'inactive-guests':
        return this.inactiveGuests.sweep(now, opts);
      case 'departed-recipients':
        return sweepDepartedRecipients(db, now, opts);
      case 'consent-records':
        return sweepConsentRecords(db, now, opts);
      case 'audit-logs':
        return sweepAuditLogs(db, now, opts);
      case 'business-offboarding':
        return this.offboarding.sweep(now, opts);
      case 'guest-reviews':
        return sweepGuestReviews(db, now, opts);
      case 'delivery-feedback':
        return sweepDeliveryFeedback(db, now, opts);
      case 'guest-push':
        return sweepGuestPush(db, now, opts);
      case 'booking-trackers':
        return sweepBookingTrackers(db, now, opts);
      case 'catalog-leftovers':
        return sweepCatalogLeftovers(db, now, opts);
      case 'alteration-details':
        return sweepAlterationDetails(db, now, opts);
      case 'estimate-details':
        return sweepEstimateDetails(db, now, opts);
      case 'statement-links':
        return sweepStatementLinks(db, now, opts);
    }
  }
}

/** One log line of counts. */
export function describe(r: SweepResult): string {
  const extra = r.detail
    ? ' ' +
      Object.entries(r.detail)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ')
    : '';
  return `Retention ${r.sweep}${r.dryRun ? ' (dry run)' : ''}: due=${r.due} affected=${r.affected} batches=${r.batches}${r.capped ? ' capped' : ''}${extra}`;
}
