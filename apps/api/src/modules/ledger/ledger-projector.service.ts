import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma';
import { LedgerProjector } from './ledger-projector';

/** Outbox rows claimed per tick. */
const BATCH = 500;
/** The repair re-arms documents changed in this window. */
const REPAIR_WINDOW_HOURS = 26;
/** …among orders created this recently (keeps the scan on the created_at index). */
const REPAIR_ORDER_AGE_DAYS = 35;

/**
 * RX-28: keeps the books current.
 *
 * - **Projector** (every 15 s, one instance at a time under `@CronLock`):
 *   claims pending lane E outbox rows and projects each unit
 *   (`LedgerProjector`). A unit that fails backs off on its outbox rows
 *   (`attempts`, `next_attempt_at`: 1, 2, 4 … 60 min, persisted), so it
 *   never holds the head of the queue; nothing it does touches a document.
 * - **Repair** (daily 04:20 server time): re-arms the orders (created in
 *   the last 35 days) and expenses changed in the last 26 h, and the orders
 *   of refunds made in that window, covering a write path with no marker,
 *   and (RX-29) every order whose stock moved in that window: an order's
 *   COGS comes from its stock rows, and consumption on an order that is
 *   never paid or invoiced (still open) has no marker of its own. A
 *   re-projection of an unchanged unit writes nothing.
 *
 * Books are projected for every business (so turning on `accounting-ledgers`
 * shows history from day one); the reads are gated, not the projection.
 */
@Injectable()
export class LedgerProjectorService {
  private readonly logger = new Logger(LedgerProjectorService.name);
  private readonly projector: LedgerProjector;

  constructor(private readonly prisma: PrismaService) {
    this.projector = new LedgerProjector(prisma);
  }

  @Cron('*/15 * * * * *')
  @CronLock('ledger:projector', { ttlMs: 120_000 })
  async processDue(): Promise<number> {
    try {
      const t = await this.projector.drain(BATCH, {
        onError: (k, err) => {
          this.logger.warn(
            `ledger projection failed for ${k}: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}`,
          );
        },
      });
      if (t.posted || t.reversed) {
        this.logger.debug(
          `ledger: ${t.units} unit(s), ${t.posted} posted, ${t.reversed} reversed`,
        );
      }
      return t.units;
    } catch (err) {
      // Not migrated yet, or the database is away: try again next tick.
      this.logger.debug(`ledger poll skipped: ${String(err).slice(0, 200)}`);
      return 0;
    }
  }

  @Cron('0 20 4 * * *')
  @CronLock('ledger:repair', { ttlMs: 30 * 60_000 })
  async repair(): Promise<number> {
    const now = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
    const since = Prisma.sql`${now} - make_interval(hours => ${REPAIR_WINDOW_HOURS})`;
    const rearm = (docType: string, source: Prisma.Sql) => Prisma.sql`
      INSERT INTO accounting_outbox (id, business_id, doc_type, doc_id, version)
      SELECT gen_random_uuid()::text, t.business_id, ${docType}, t.id, 1
      FROM (${source}) t
      ON CONFLICT (business_id, doc_type, doc_id, version)
      DO UPDATE SET projected_at = NULL
      WHERE accounting_outbox.projected_at IS NOT NULL`;
    try {
      const orders = await this.prisma.$executeRaw(
        rearm(
          'sales_invoice',
          Prisma.sql`
            SELECT o.business_id, o.id FROM orders o
            WHERE o.created_at >= ${now} - make_interval(days => ${REPAIR_ORDER_AGE_DAYS})
              AND o.updated_at >= ${since}
            UNION
            SELECT p.business_id, p.order_id FROM refunds r
            JOIN payments p ON p.id = r.payment_id AND p.business_id = r.business_id
            WHERE r.refunded_at >= ${since} OR r.updated_at >= ${since}
            UNION
            SELECT st.business_id, st.order_id FROM stock_transactions st
            WHERE st.performed_at >= ${since} AND st.order_id IS NOT NULL`,
        ),
      );
      const expenses = await this.prisma.$executeRaw(
        rearm(
          'expense',
          Prisma.sql`SELECT e.business_id, e.id FROM expenses e WHERE e.updated_at >= ${since}`,
        ),
      );
      if (orders + expenses) {
        this.logger.log(
          `ledger repair re-armed ${orders} order(s), ${expenses} expense(s)`,
        );
      }
      return orders + expenses;
    } catch (err) {
      this.logger.warn(`ledger repair skipped: ${String(err).slice(0, 200)}`);
      return 0;
    }
  }
}
