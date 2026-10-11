import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { ASSISTANT_RETENTION } from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';

/** Sessions purged per batch, so one sweep never holds a long transaction. */
const BATCH = 200;

/** Upper bound on batches per sweep; the rest waits for tomorrow. */
const MAX_BATCHES = 50;

const DAY_MS = 86_400_000;

/**
 * Transcript retention (BE-AI-16, decision D11, brief §8.8).
 *
 * Daily: a conversation deleted more than `deletedDays` ago, or with no new
 * message for `inactiveDays`, is purged with its messages and feedback. Its
 * tool-call rows stay as the audit record (their foreign keys SET NULL),
 * with the payload columns cleared first: what was run, by whom, when and
 * whether it was approved survives; the input, output and error text do not.
 * `AuditLog` rows (the intent recorded before every gated tool) are never
 * touched. The numbers live in `@ocopus/domain` beside the disclosure copy.
 */
@Injectable()
export class AgentRetentionService {
  private readonly logger = new Logger(AgentRetentionService.name);

  constructor(private readonly prisma: PrismaService) {}

  // 03:45, staggered from the other 3 AM sweeps.
  @Cron('45 3 * * *')
  @CronLock('agent:retention', { ttlMs: 15 * 60 * 1000 })
  async sweep(now: Date = new Date()): Promise<{ purged: number }> {
    const deletedBefore = new Date(
      now.getTime() - ASSISTANT_RETENTION.deletedDays * DAY_MS,
    );
    const inactiveBefore = new Date(
      now.getTime() - ASSISTANT_RETENTION.inactiveDays * DAY_MS,
    );

    // Repeated in every statement below, so a conversation someone wrote to
    // between the select and the delete is not purged.
    const due = {
      OR: [
        { deletedAt: { lt: deletedBefore } },
        { lastMessageAt: { lt: inactiveBefore } },
      ],
    };

    let purged = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const batch = await this.prisma.agentSession.findMany({
        where: due,
        select: { id: true },
        take: BATCH,
      });
      if (!batch.length) break;
      const ids = batch.map((s) => s.id);
      await this.prisma.$transaction([
        // Keep the audit facts, drop the payload. Platform-wide by design:
        // the sweep is not a tenant request, and `sessionId IN (…)` pins it
        // to exactly the sessions selected above.
        this.prisma.agentToolCall.updateMany({
          where: { sessionId: { in: ids }, session: due },
          data: {
            input: Prisma.DbNull,
            output: Prisma.DbNull,
            errorText: null,
          },
        }),
        this.prisma.agentSession.deleteMany({
          where: { id: { in: ids }, ...due },
        }),
      ]);
      purged += ids.length;
      if (batch.length < BATCH) break;
    }

    // Tool-call rows whose conversation went some other way (a user's
    // account hard-deleted cascades the session and SETs NULL here) lose
    // their payload too.
    await this.prisma.agentToolCall.updateMany({
      where: {
        sessionId: null,
        OR: [
          { input: { not: Prisma.DbNull } },
          { output: { not: Prisma.DbNull } },
          { errorText: { not: null } },
        ],
      },
      data: { input: Prisma.DbNull, output: Prisma.DbNull, errorText: null },
    });

    // The allowance ledger keeps the counts; who sent a turn, and in which
    // conversation, goes after the same 180 days as the conversation.
    await this.prisma.aiAllowanceLedger.updateMany({
      where: {
        createdAt: { lt: inactiveBefore },
        OR: [{ userId: { not: null } }, { sessionId: { not: null } }],
      },
      data: { userId: null, sessionId: null },
    });

    if (purged > 0) {
      this.logger.log(`Assistant retention: purged ${purged} conversation(s)`);
    }
    return { purged };
  }
}
