import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { dateOnlyKeyInTz } from 'src/lib/common/utils/date.util';

/**
 * Per-operator daily message cap.
 *
 * Read from the environment rather than a plan tier because no tier currently
 * carries an assistant allowance, and inventing one here would put a number in
 * the code that billing has never agreed to. Unset means unlimited, which is
 * also what `/status` reports by omitting `quota` entirely — the UI then shows
 * no counter rather than a misleading one.
 */
const LIMIT_ENV = 'AGENT_DAILY_MESSAGE_LIMIT';

export interface AgentUsageSummary {
  messagesUsed: number;
  /** `null` means the cap is unlimited; the field is present, the ceiling isn't. */
  messagesLimit: number | null;
}

export interface RecordUsageInput {
  restaurantId: string;
  userId: string;
  promptTokens: number;
  completionTokens: number;
}

@Injectable()
export class AgentUsageService {
  private readonly logger = new Logger(AgentUsageService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * The configured ceiling, or `null` when quotas are off.
   *
   * Read per call rather than cached at construction so a deployment can change
   * it without a restart, and because a malformed value must not be baked in.
   */
  limit(): number | null {
    const raw = process.env[LIMIT_ENV];
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      this.logger.warn(
        `${LIMIT_ENV}="${raw}" is not a positive integer; treating the assistant as unlimited.`,
      );
      return null;
    }
    return parsed;
  }

  /**
   * Today's usage for this operator, or `undefined` when quotas are off.
   *
   * `undefined` rather than a zero row: the contract distinguishes "quota not
   * enforced for this business" (field absent) from "unlimited on this plan"
   * (`messagesLimit: null`), and only the first is true here.
   */
  async summary(
    restaurantId: string,
    userId: string,
  ): Promise<AgentUsageSummary | undefined> {
    const limit = this.limit();
    if (limit === null) return undefined;

    const row = await this.today(restaurantId, userId);
    return { messagesUsed: row?.messages ?? 0, messagesLimit: limit };
  }

  /**
   * Refuse the turn when the operator has spent today's allowance.
   *
   * Checked before the user's message is persisted: a question that was never
   * going to be answered should not be left sitting in the transcript looking
   * like the assistant ignored it.
   */
  async assertWithinQuota(restaurantId: string, userId: string): Promise<void> {
    const limit = this.limit();
    if (limit === null) return;

    const row = await this.today(restaurantId, userId);
    const used = row?.messages ?? 0;
    if (used < limit) return;

    throw new HttpException(
      {
        code: 'QUOTA_EXCEEDED',
        message: `You have used all ${limit} assistant messages for today. The allowance resets at midnight.`,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Add one message and its tokens to today's row.
   *
   * Never throws. This runs from the stream's `onFinish`, after the response
   * has already reached the operator, so a failure here has nowhere to surface
   * — and an accounting write is not worth an unhandled rejection.
   */
  async record(input: RecordUsageInput): Promise<void> {
    try {
      const date = await this.businessDate(input.restaurantId);
      await this.prisma.agentUsageDaily.upsert({
        where: {
          restaurantId_userId_date: {
            restaurantId: input.restaurantId,
            userId: input.userId,
            date,
          },
        },
        create: {
          restaurantId: input.restaurantId,
          userId: input.userId,
          date,
          messages: 1,
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
        },
        update: {
          messages: { increment: 1 },
          promptTokens: { increment: input.promptTokens },
          completionTokens: { increment: input.completionTokens },
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to record agent usage for business ${input.restaurantId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async today(restaurantId: string, userId: string) {
    const date = await this.businessDate(restaurantId);
    return this.prisma.agentUsageDaily.findUnique({
      where: {
        restaurantId_userId_date: { restaurantId, userId, date },
      },
      select: { messages: true },
    });
  }

  /**
   * The calendar day in the business's own timezone.
   *
   * A UTC day would reset an Indian outlet's allowance at 5:30am, mid-service
   * for a late-night kitchen and hours after the shift they were working when
   * they hit the cap.
   */
  private async businessDate(restaurantId: string): Promise<Date> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    return dateOnlyKeyInTz(new Date(), restaurant?.timezone ?? 'UTC');
  }
}
