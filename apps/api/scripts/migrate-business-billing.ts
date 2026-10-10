/**
 * Per-business billing, part two (platform-admin brief §3.2, D5). Run once
 * per environment AFTER `20261023100000_business_billing` is applied; that
 * migration already moved each payer's live paid row to their primary
 * business, gave their other businesses a `comp` row until the primary's
 * next renewal, and gave every other business a Free row. This script does
 * the parts that call out:
 *
 *   1. patch    PATCH each migrated Dodo subscription's metadata with its
 *               business (`restaurant_id`, `billing_user_id`, `plan_slug`,
 *               `env`) and flag the row `migratedPrimary`.
 *   2. amounts  read each Dodo subscription's recurring amount, period and
 *               interval, store them, and write the backfill MRR event
 *               (`backfill = true`), so the MRR ledger starts exact.
 *   3. grace    open the 7-day read-only grace for businesses with features
 *               their plan no longer grants (e.g. a Free business with KDS on).
 *   4. notices  the migration email to each payer with a migrated plan
 *               (once per payer, through MailService; MAIL_DELIVERY=off
 *               records it as suppressed).
 *
 * **Dry run by default**: it reads and prints counts only. Pass `--apply`
 * to change anything. **Resumable**: every step skips what it already did
 * (row flags, existing MRR events, open grace windows, notice_deliveries),
 * so an interrupted run can simply be run again. Output is counts only: no
 * ids, names or emails.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"rootDir":"."}' pnpm --filter api exec \
 *     ts-node -r tsconfig-paths/register --transpile-only \
 *     scripts/migrate-business-billing.ts [--apply] \
 *     [--step patch|amounts|grace|notices] [--limit N]
 *
 * Never point it at Dodo test data from production or the reverse:
 * DODO_TEST_MODE decides which Dodo it talks to.
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { Prisma } from '@prisma/client';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MailModule } from 'src/modules/mail/mail.module';
import { DodoService } from 'src/modules/subscription/dodo/dodo.service';
import { BillingNoticeService } from 'src/modules/subscription/billing-notice.service';
import { SubscriptionService } from 'src/modules/subscription/subscription.service';
import {
  billingConfig,
  LIVE_STATUSES,
  mrrOfRow,
  recordMrr,
  resolveEntitlement,
} from 'src/lib/billing';

const STEPS = ['patch', 'amounts', 'grace', 'notices'] as const;
type Step = (typeof STEPS)[number];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, MailModule],
  providers: [DodoService, BillingNoticeService],
})
class BillingScriptModule {}

function meta(row: { metadata: Prisma.JsonValue }): Record<string, unknown> {
  return row.metadata &&
    typeof row.metadata === 'object' &&
    !Array.isArray(row.metadata)
    ? (row.metadata as Record<string, unknown>)
    : {};
}

async function main() {
  const apply = process.argv.includes('--apply');
  const only = arg('step') as Step | undefined;
  if (only && !STEPS.includes(only))
    throw new Error(`--step must be one of ${STEPS.join(', ')}`);
  const limit = Number(arg('limit') ?? 5000);
  const run = (s: Step) => !only || only === s;

  const app = await NestFactory.createApplicationContext(BillingScriptModule, {
    logger: ['error', 'warn'],
  });
  const prisma = app.get(PrismaService);
  const dodo = app.get(DodoService);
  const notices = app.get(BillingNoticeService);
  const counts: Record<string, number> = {};
  const bump = (k: string, n = 1) => (counts[k] = (counts[k] ?? 0) + n);
  const env = process.env.NODE_ENV ?? 'development';

  try {
    // Rows the migration moved: Dodo rows that existed before it and have a
    // business. Anything Dodo-sourced created afterwards came from a
    // per-business checkout and already carries the metadata.
    const applied = await prisma.$queryRaw<{ finished_at: Date | null }[]>`
      SELECT finished_at FROM _prisma_migrations
      WHERE migration_name = '20261023100000_business_billing'`;
    const cutoff = applied[0]?.finished_at ?? new Date();
    const migrated = await prisma.subscription.findMany({
      where: {
        source: 'dodo',
        dodoSubscriptionId: { not: null },
        status: { in: [...LIVE_STATUSES] },
        createdAt: { lt: cutoff },
      },
      include: { plan: { select: { slug: true } } },
      take: limit,
    });
    bump('migrated_dodo_rows', migrated.length);
    bump('needs_a_business', migrated.filter((r) => !r.restaurantId).length);

    // 1. Dodo metadata
    if (run('patch')) {
      for (const row of migrated) {
        if (!row.restaurantId) continue;
        if (meta(row).migratedPrimary === true) {
          bump('patch_already_done');
          continue;
        }
        bump('patch_pending');
        if (!apply) continue;
        try {
          await dodo.updateMetadata(row.dodoSubscriptionId!, {
            restaurant_id: row.restaurantId,
            billing_user_id: row.billingUserId,
            plan_slug: row.plan.slug,
            env,
          });
          await prisma.subscription.update({
            where: { id: row.id },
            data: {
              metadata: {
                ...meta(row),
                migratedPrimary: true,
                dodoMetadataPatchedAt: new Date().toISOString(),
              } as Prisma.InputJsonValue,
            },
          });
          bump('patch_done');
        } catch {
          bump('patch_failed');
        }
      }
    }

    // 2. Recurring amounts + backfill MRR events
    if (run('amounts')) {
      for (const row of migrated) {
        const hasEvent = await prisma.subscriptionMrrEvent.findFirst({
          where: { subscriptionId: row.id },
          select: { id: true },
        });
        if (row.recurringAmountPaise !== null && hasEvent) {
          bump('amounts_already_done');
          continue;
        }
        bump('amounts_pending');
        if (!apply) continue;
        try {
          const snap = await dodo.getSubscription(row.dodoSubscriptionId!);
          const updated = await prisma.subscription.update({
            where: { id: row.id },
            data: {
              recurringAmountPaise: snap.recurringPreTaxAmount,
              ...(snap.previousBillingDate
                ? { currentPeriodStart: new Date(snap.previousBillingDate) }
                : {}),
              ...(snap.nextBillingDate
                ? { currentPeriodEnd: new Date(snap.nextBillingDate) }
                : {}),
              currency: (snap.currency ?? row.currency).toUpperCase(),
            },
          });
          if (!hasEvent) {
            await recordMrr(prisma, {
              restaurantId: updated.restaurantId,
              subscriptionId: updated.id,
              after: mrrOfRow(updated),
              currency: updated.currency,
              occurredAt: new Date(),
              cause: 'backfill:20261023100000_business_billing',
              backfill: true,
            });
          }
          bump('amounts_done');
        } catch {
          bump('amounts_failed');
        }
      }
    }

    // 3. Grace for features over the business's tier
    if (run('grace')) {
      const businesses = await prisma.restaurant.findMany({
        where: { status: { not: 'deleted' } },
        select: {
          id: true,
          type: true,
          enabledFeatures: true,
          featureGraceExpiresAt: true,
        },
        take: limit,
      });
      const now = new Date();
      for (const biz of businesses) {
        const { tier } = await resolveEntitlement(prisma, biz.id, now);
        if (!SubscriptionService.exceedsTier(biz, tier)) continue;
        if (biz.featureGraceExpiresAt && biz.featureGraceExpiresAt > now) {
          bump('grace_already_open');
          continue;
        }
        bump('grace_pending');
        if (!apply) continue;
        await prisma.restaurant.update({
          where: { id: biz.id },
          data: {
            featureGraceExpiresAt: new Date(
              now.getTime() + billingConfig().featureGraceDays * 86_400_000,
            ),
          },
        });
        bump('grace_opened');
      }
    }

    // 4. Migration notices, once per payer
    if (run('notices')) {
      const payers = new Set(
        migrated.filter((r) => r.restaurantId).map((r) => r.billingUserId),
      );
      for (const userId of payers) {
        const sent = await prisma.noticeDelivery.findUnique({
          where: {
            noticeKey_userId: { noticeKey: 'migration:20261023', userId },
          },
          select: { status: true, error: true },
        });
        if (
          sent &&
          (sent.status !== 'failed' || !sent.error?.startsWith('deferred'))
        ) {
          bump('notice_already_done');
          continue;
        }
        bump('notice_pending');
        if (!apply) continue;
        bump(`notice_${await notices.notifyMigration(userId)}`);
      }
    }
  } finally {
    await app.close();
  }

  process.stdout.write(
    apply ? 'APPLIED\n' : 'DRY RUN (pass --apply to change anything)\n',
  );
  for (const [k, v] of Object.entries(counts).sort()) {
    // Counts only: never ids, names or emails.
    process.stdout.write(`${k.padEnd(24)} ${v}\n`);
  }
}

main().catch((err) => {
  process.stderr.write(
    `migrate-business-billing failed: ${err instanceof Error ? err.message : err}\n`,
  );
  process.exit(1);
});
