import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  AgentSessionService,
  type AgentSessionContext,
} from './agent-session.service';
import type { MessageFeedbackDto } from './dto';

/**
 * Thumbs up/down on an assistant answer.
 *
 * Its own service rather than another method on `AgentSessionService`, which
 * already owns sessions, messages, cursors, the tool-call audit trail and
 * titling. Ratings share nothing with any of that except the ownership check,
 * and that is exactly what `requireMessage` is for.
 */
@Injectable()
export class AgentFeedbackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: AgentSessionService,
  ) {}

  /**
   * Record how an answer landed.
   *
   * Idempotent per (message, operator): re-rating replaces rather than
   * accumulates, which is what the contract promises and what a UI where the
   * thumb is a toggle needs — a double-click must not leave two rows behind.
   *
   * The rating is the operator's own. `GET /sessions/:id` only ever returns the
   * caller's, so a manager's thumbs-down is not something the owner reads off
   * a shared thread.
   */
  async rate(
    ctx: AgentSessionContext,
    messageId: string,
    dto: MessageFeedbackDto,
  ): Promise<void> {
    // Proves the message is in a thread this operator owns, in this business.
    // Without it a message id alone would be enough to rate someone else's.
    const message = await this.sessions.requireMessage(ctx, messageId);

    if (message.role !== 'assistant') {
      // Rating your own question is meaningless, and silently accepting it
      // would put rows in the table that no reviewer can interpret.
      throw new BadRequestException({
        code: 'INVALID_FEEDBACK_TARGET',
        message: 'Only assistant answers can be rated.',
      });
    }

    const data = { rating: dto.rating, note: dto.note ?? null };
    await this.prisma.agentFeedback.upsert({
      where: { messageId_userId: { messageId, userId: ctx.userId } },
      create: { messageId, userId: ctx.userId, ...data },
      update: data,
    });
  }
}
