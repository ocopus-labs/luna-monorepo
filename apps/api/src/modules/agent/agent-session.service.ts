import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
// `Prisma` is imported as a value, not just a type: writing SQL NULL into an
// optional Json column needs the `Prisma.DbNull` sentinel, since a plain
// `null` is how you ask for the JSON value `null` instead.
import { Prisma } from '@prisma/client';
import type { AgentMessage, AgentSession } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { ToolCallRecord } from './agent-tool-call';
import {
  decodeParts,
  encodeParts,
  encodeToolErrorText,
} from './agent-message-parts';
import {
  decodeMessageCursor,
  decodeSessionCursor,
  encodeMessageCursor,
  encodeSessionCursor,
  type SessionCursor,
} from './agent-cursor';
import type {
  CreateSessionDto,
  GetSessionDto,
  ListSessionsDto,
  UpdateSessionDto,
} from './dto';
import { MAX_TITLE_LENGTH } from './dto';

/**
 * Who is asking. Every query in this service filters on both fields — a
 * conversation is scoped to a business *and* to the operator who had it. A
 * manager sharing a tenant with the owner must not be able to read the owner's
 * threads, so `restaurantId` alone would not be enough isolation here.
 */
export interface AgentSessionContext {
  restaurantId: string;
  userId: string;
}

const DEFAULT_SESSION_LIMIT = 30;
const DEFAULT_MESSAGE_LIMIT = 50;

/** Contract shape (docs/contracts/agent-api.md §3). */
export interface AgentSessionDto {
  id: string;
  title: string | null;
  pinned: boolean;
  archived: boolean;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
  providerSlug: string | null;
  modelId: string | null;
}

/** A tool call ready to be written to the audit trail. */
export interface ToolCallInput extends ToolCallRecord {
  /** Measured by the SDK around the tool's own execution, not the whole step. */
  durationMs?: number;
  /** The operator who answered the approval, once one has been answered. */
  approvedBy?: string;
}

export interface AgentMessageDto {
  id: string;
  role: 'user' | 'assistant';
  parts: unknown[];
  createdAt: string;
  feedback?: 'up' | 'down';
  usage?: {
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    modelId: string;
  };
}

type MessageWithFeedback = AgentMessage & {
  feedback?: { rating: string }[];
};

export function toSessionDto(session: AgentSession): AgentSessionDto {
  return {
    id: session.id,
    title: session.title,
    pinned: session.pinned,
    archived: session.archived,
    messageCount: session.messageCount,
    lastMessageAt: session.lastMessageAt.toISOString(),
    createdAt: session.createdAt.toISOString(),
    providerSlug: session.providerSlug,
    modelId: session.modelId,
  };
}

export function toMessageDto(message: MessageWithFeedback): AgentMessageDto {
  const rating = message.feedback?.[0]?.rating;
  return {
    id: message.id,
    role: message.role === 'assistant' ? 'assistant' : 'user',
    // The single decode point. Prisma types JSON columns as JsonValue; the
    // column always holds the UIMessage part array, but a hand-written row
    // could hold anything, so `decodeParts` narrows rather than asserts — and
    // it is where tool payloads encrypted at rest come back.
    parts: decodeParts(message.parts),
    createdAt: message.createdAt.toISOString(),
    ...(rating === 'up' || rating === 'down' ? { feedback: rating } : {}),
    ...(message.promptTokens !== null &&
    message.completionTokens !== null &&
    message.latencyMs !== null &&
    message.modelId !== null
      ? {
          usage: {
            promptTokens: message.promptTokens,
            completionTokens: message.completionTokens,
            latencyMs: message.latencyMs,
            modelId: message.modelId,
          },
        }
      : {}),
  };
}

@Injectable()
export class AgentSessionService {
  private readonly logger = new Logger(AgentSessionService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ==================== sessions ====================

  async create(
    ctx: AgentSessionContext,
    dto: CreateSessionDto,
  ): Promise<AgentSessionDto> {
    const session = await this.prisma.agentSession.create({
      data: {
        restaurantId: ctx.restaurantId,
        userId: ctx.userId,
        title: dto.title ?? null,
      },
    });
    return toSessionDto(session);
  }

  async list(
    ctx: AgentSessionContext,
    dto: ListSessionsDto,
  ): Promise<{ sessions: AgentSessionDto[]; nextCursor?: string }> {
    const limit = dto.limit ?? DEFAULT_SESSION_LIMIT;

    const where: Prisma.AgentSessionWhereInput = {
      restaurantId: ctx.restaurantId,
      userId: ctx.userId,
      deletedAt: null,
      archived: dto.archived ?? false,
    };

    if (dto.q?.trim()) {
      const matchedIds = await this.searchSessionIds(ctx, dto.q.trim());
      if (!matchedIds.length) return { sessions: [] };
      where.id = { in: matchedIds };
    }

    if (dto.cursor) {
      const after = decodeSessionCursor(dto.cursor);
      if (!after) {
        throw new BadRequestException({
          code: 'INVALID_CURSOR',
          message: 'That page marker is not valid. Reload the list.',
        });
      }
      // Nested in AND so it cannot collide with a future OR on the base filter,
      // and so the tenant predicate above always applies.
      where.AND = [keysetAfter(after)];
    }

    // Over-fetch by one to detect a further page without a second COUNT.
    const rows = await this.prisma.agentSession.findMany({
      where,
      // Deterministic to the last tiebreak: pagination silently skips or
      // repeats rows when the sort is ambiguous, and lastMessageAt collides
      // whenever two sessions are touched in the same millisecond.
      orderBy: [{ pinned: 'desc' }, { lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      sessions: page.map(toSessionDto),
      ...(rows.length > limit && last
        ? { nextCursor: encodeSessionCursor(last) }
        : {}),
    };
  }

  /**
   * Session ids whose title or message text matches `q`.
   *
   * Raw SQL because the searchable text lives inside the `parts` JSONB array,
   * one element per part. Matching `parts::text` instead would be far simpler
   * and quietly wrong — it would also match tool names, argument keys and
   * result payloads, so searching "order" would return every session that ever
   * touched an order tool. Unnesting and filtering to `type = 'text'` restricts
   * the match to what was actually said.
   *
   * That restriction is now also what makes search survive encryption: tool
   * `input` and `output` are ciphertext at rest (see `agent-message-parts.ts`)
   * and could never be matched by ILIKE, while text parts — the only thing this
   * query looks at — stay readable.
   *
   * The tenant predicate is repeated here rather than inherited: this query
   * bypasses the Prisma `where` clause the rest of the service relies on.
   */
  private async searchSessionIds(
    ctx: AgentSessionContext,
    q: string,
  ): Promise<string[]> {
    // Escape LIKE metacharacters so a literal "%" searches for "%".
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT s.id
      FROM agent_sessions s
      WHERE s.restaurant_id = ${ctx.restaurantId}
        AND s.user_id = ${ctx.userId}
        AND s.deleted_at IS NULL
        AND (
          s.title ILIKE ${pattern}
          OR EXISTS (
            SELECT 1
            FROM agent_messages m,
                 LATERAL jsonb_array_elements(m.parts) AS p
            WHERE m.session_id = s.id
              AND m.superseded_at IS NULL
              AND p->>'type' = 'text'
              AND p->>'text' ILIKE ${pattern}
          )
        )
      LIMIT 500
    `;
    return rows.map((r) => r.id);
  }

  async get(
    ctx: AgentSessionContext,
    sessionId: string,
    dto: GetSessionDto = {},
  ): Promise<{
    session: AgentSessionDto;
    messages: AgentMessageDto[];
    prevCursor?: string;
  }> {
    const session = await this.requireSession(ctx, sessionId);
    const limit = dto.limit ?? DEFAULT_MESSAGE_LIMIT;

    let before: number | undefined;
    if (dto.before) {
      const decoded = decodeMessageCursor(dto.before);
      if (decoded === null) {
        throw new BadRequestException({
          code: 'INVALID_CURSOR',
          message: 'That page marker is not valid. Reload the conversation.',
        });
      }
      before = decoded;
    }

    // Fetched newest-first so "the last N messages" is one indexed read, then
    // reversed for display. Paging backwards walks further into the past along
    // the same order. `seq` is unique within a session and the `where` is
    // already pinned to a session this operator owns, so the predicate cannot
    // reach outside it — which `cursor: { id }` could not promise.
    const rows = await this.prisma.agentMessage.findMany({
      where: {
        sessionId: session.id,
        // A regenerated turn is kept for the audit trail hanging off it, not
        // for the operator to read. Showing both would render the thread twice.
        supersededAt: null,
        ...(before !== undefined ? { seq: { lt: before } } : {}),
      },
      orderBy: { seq: 'desc' },
      take: limit + 1,
      include: {
        // Only this operator's own rating; another user's thumbs-down on a
        // shared message is not theirs to see.
        feedback: { where: { userId: ctx.userId }, select: { rating: true } },
      },
    });

    const page = rows.slice(0, limit);
    // `page` is still newest-first here; its last entry is the oldest message
    // on this page, which is where the next backward page starts.
    const oldest = page[page.length - 1];
    const hasMore = rows.length > limit && oldest !== undefined;

    return {
      session: toSessionDto(session),
      messages: page.reverse().map(toMessageDto),
      ...(hasMore ? { prevCursor: encodeMessageCursor(oldest.seq) } : {}),
    };
  }

  async update(
    ctx: AgentSessionContext,
    sessionId: string,
    dto: UpdateSessionDto,
  ): Promise<AgentSessionDto> {
    await this.requireSession(ctx, sessionId);

    const session = await this.prisma.agentSession.update({
      where: { id: sessionId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.pinned !== undefined ? { pinned: dto.pinned } : {}),
        ...(dto.archived !== undefined ? { archived: dto.archived } : {}),
      },
    });
    return toSessionDto(session);
  }

  /**
   * Soft delete. The row stays so the `AgentToolCall` audit trail hanging off
   * its messages survives — an operator tidying their sidebar should not be
   * able to erase the record of what the assistant changed in the business.
   */
  async remove(ctx: AgentSessionContext, sessionId: string): Promise<void> {
    await this.requireSession(ctx, sessionId);
    await this.prisma.agentSession.update({
      where: { id: sessionId },
      data: { deletedAt: new Date() },
    });
  }

  /**
   * Load a session or refuse.
   *
   * A session belonging to another user is reported as missing, not forbidden:
   * a 403 would confirm the id exists, turning this endpoint into an oracle for
   * enumerating other operators' conversations.
   */
  async requireSession(
    ctx: AgentSessionContext,
    sessionId: string,
  ): Promise<AgentSession> {
    const session = await this.prisma.agentSession.findFirst({
      where: {
        id: sessionId,
        restaurantId: ctx.restaurantId,
        userId: ctx.userId,
        deletedAt: null,
      },
    });
    if (!session) {
      throw new NotFoundException({
        code: 'SESSION_NOT_FOUND',
        message: 'That conversation no longer exists.',
      });
    }
    return session;
  }

  // ==================== messages ====================

  /**
   * Full transcript in model order, for replaying into `streamText`.
   *
   * Unbounded on purpose at this size: a session's history is what the model
   * needs to answer coherently, and truncating it silently makes the assistant
   * forget the middle of a conversation. Context-window trimming belongs in the
   * chat service where the model's limit is known, not here.
   */
  async loadHistory(sessionId: string): Promise<AgentMessageDto[]> {
    const rows = await this.prisma.agentMessage.findMany({
      // Superseded turns are excluded, which is the whole point of regeneration:
      // replaying the answer the operator rejected would put it straight back
      // into the model's context and invite the same reply again.
      where: { sessionId, supersededAt: null },
      orderBy: { seq: 'asc' },
    });
    return rows.map((m) => toMessageDto(m));
  }

  /**
   * Append a turn.
   *
   * `seq` is allocated from the session's own counter inside a transaction, so
   * two concurrent sends cannot both claim the same slot — the
   * `@@unique([sessionId, seq])` index would reject the second, and the
   * increment-then-read below is what stops it happening in the first place.
   */
  async appendMessage(
    sessionId: string,
    message: {
      role: 'user' | 'assistant';
      parts: unknown[];
      promptTokens?: number;
      completionTokens?: number;
      latencyMs?: number;
      modelId?: string;
      providerSlug?: string;
    },
  ): Promise<AgentMessage> {
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.agentSession.update({
        where: { id: sessionId },
        data: {
          messageCount: { increment: 1 },
          lastMessageAt: new Date(),
          ...(message.providerSlug
            ? { providerSlug: message.providerSlug }
            : {}),
          ...(message.modelId ? { modelId: message.modelId } : {}),
        },
        select: { messageCount: true },
      });

      return tx.agentMessage.create({
        data: {
          sessionId,
          role: message.role,
          parts: encodeParts(message.parts) as Prisma.InputJsonValue,
          seq: session.messageCount,
          promptTokens: message.promptTokens ?? null,
          completionTokens: message.completionTokens ?? null,
          latencyMs: message.latencyMs ?? null,
          modelId: message.modelId ?? null,
        },
      });
    });
  }

  /**
   * Replace the most recent assistant turn.
   *
   * The approval flow re-runs a turn that was already persisted in its paused
   * state: the SDK re-sends the pending assistant message with the operator's
   * answer attached, and the resumed run produces the *complete* message. That
   * supersedes the paused one rather than following it, so appending would
   * leave a truncated duplicate in the transcript.
   */
  async replaceMessage(
    messageId: string,
    message: {
      parts: unknown[];
      promptTokens?: number;
      completionTokens?: number;
      latencyMs?: number;
      modelId?: string;
    },
  ): Promise<AgentMessage> {
    return this.prisma.agentMessage.update({
      where: { id: messageId },
      data: {
        parts: encodeParts(message.parts) as Prisma.InputJsonValue,
        promptTokens: message.promptTokens ?? null,
        completionTokens: message.completionTokens ?? null,
        latencyMs: message.latencyMs ?? null,
        modelId: message.modelId ?? null,
      },
    });
  }

  /**
   * Write the audit trail for a finished turn's tool calls.
   *
   * Upserted rather than inserted because an approval continuation replaces the
   * message it resumes: the same `toolCallId` comes back with a later state and
   * an answer attached, and the row should move forward rather than collide
   * with `@@unique([messageId, toolCallId])`.
   *
   * Never throws. The operator has already seen the answer stream; failing the
   * request afterwards would report a failure that did not happen, and the
   * destructive calls are separately guaranteed by `AuditLog` — see
   * `McpContextFactory.build`, where a failed audit write on a destructive
   * action is fatal to the call itself.
   */
  async recordToolCalls(
    context: { messageId: string; sessionId: string; restaurantId: string },
    calls: ToolCallInput[],
  ): Promise<void> {
    if (!calls.length) return;

    for (const call of calls) {
      // The approver is stamped only once the call has actually been answered;
      // a pending approval has no one to name yet, and writing the requester
      // there would read as though they had approved their own refund.
      const answered = call.approved !== undefined;
      const data = {
        toolName: call.toolName,
        state: call.state,
        input: jsonOrNull(call.input),
        output: jsonOrNull(call.outputSummary),
        // Encrypted like the transcript's errorText (BE-AI-11).
        errorText: encodeToolErrorText(call.errorText),
        requiredApproval: call.requiredApproval,
        approved: call.approved ?? null,
        approvedBy: answered ? (call.approvedBy ?? null) : null,
        approvedAt: answered ? new Date() : null,
        durationMs: call.durationMs ?? null,
      };

      // Who answered and when is written once, by `claimApprovals`; a later
      // save of the turn must not move the audit timestamp.
      const { approvedBy: _by, approvedAt: _at, ...update } = data;
      void _by;
      void _at;

      try {
        await this.prisma.agentToolCall.upsert({
          where: {
            messageId_toolCallId: {
              messageId: context.messageId,
              toolCallId: call.toolCallId,
            },
          },
          create: {
            messageId: context.messageId,
            sessionId: context.sessionId,
            restaurantId: context.restaurantId,
            toolCallId: call.toolCallId,
            ...data,
          },
          update,
        });
      } catch (err) {
        this.logger.error(
          `Failed to record tool call ${call.toolName} (${call.toolCallId}) ` +
            `on message ${context.messageId}: ` +
            // Name and Prisma code only: a validation message prints the
            // arguments, which include the tool input.
            errorLabel(err),
        );
      }
    }
  }

  /**
   * How this business writes numbers and dates.
   *
   * Falls back rather than throwing: a missing business row is already a 404
   * everywhere else in the request, and `/status` failing over a formatting
   * hint would take the whole assistant down with it.
   */
  async businessLocale(
    restaurantId: string,
  ): Promise<{ currency: string; timezone: string }> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { currency: true, timezone: true },
    });
    return {
      currency: business?.currency ?? 'INR',
      timezone: business?.timezone ?? 'UTC',
    };
  }

  /**
   * The last persisted assistant turn, if the newest message is one.
   *
   * Returns the row as stored, so `parts` is still encoded — run it through
   * `decodeParts` before reading any tool payload off it. `loadHistory` is the
   * decoded path and is what the chat service uses.
   */
  async findTrailingAssistantMessage(
    sessionId: string,
  ): Promise<AgentMessage | null> {
    const last = await this.prisma.agentMessage.findFirst({
      where: { sessionId, supersededAt: null },
      orderBy: { seq: 'desc' },
    });
    return last?.role === 'assistant' ? last : null;
  }

  // ==================== approvals ====================

  /**
   * Claim the answered approvals of a paused turn, exactly once (BE-AI-01).
   *
   * Each `agent_tool_calls` row moves `approval-requested` →
   * `approval-responded` with a conditional update, and the answered turn is
   * written back, in one transaction **before** the model runs. Postgres row
   * locks make the second of two concurrent continuations wait for the first
   * and then match nothing, so it loses the claim and gets a 409 instead of
   * reaching the SDK, which would run the approved tool a second time
   * (AI-06). A turn copied by `branch` has no tool-call rows at all, so its
   * approvals cannot be claimed either: the copy is a conversation that has
   * not done anything yet.
   *
   * Every predicate carries the session and the tenant, so a forged message id
   * from another business matches no row.
   */
  async claimApprovals(args: {
    restaurantId: string;
    sessionId: string;
    messageId: string;
    userId: string;
    answers: readonly { toolCallId: string; approved: boolean }[];
    /** The answered turn, built server-side by `applyApprovalAnswers`. */
    parts: unknown[];
    answeredAt: Date;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      for (const answer of args.answers) {
        const claimed = await tx.agentToolCall.updateMany({
          where: {
            restaurantId: args.restaurantId,
            sessionId: args.sessionId,
            messageId: args.messageId,
            toolCallId: answer.toolCallId,
            state: 'approval-requested',
          },
          data: {
            state: 'approval-responded',
            approved: answer.approved,
            approvedBy: args.userId,
            approvedAt: args.answeredAt,
          },
        });
        if (claimed.count !== 1) {
          throw new ConflictException({
            code: 'NOTHING_TO_RESUME',
            message:
              'This action was already answered, or is no longer waiting for an answer.',
          });
        }
      }

      const written = await tx.agentMessage.updateMany({
        where: {
          id: args.messageId,
          sessionId: args.sessionId,
          supersededAt: null,
          session: { restaurantId: args.restaurantId },
        },
        data: { parts: encodeParts(args.parts) as Prisma.InputJsonValue },
      });
      if (written.count !== 1) {
        throw new ConflictException({
          code: 'NOTHING_TO_RESUME',
          message: 'This conversation changed before the answer arrived.',
        });
      }
    });
  }

  // ==================== regeneration ====================

  /**
   * Load a message or refuse, proving the caller owns the thread it is in.
   *
   * The join through `session` is what makes this safe: a message id is
   * guessable in the sense that any id is, and without the tenant *and* owner
   * predicate on the session, rating or forking someone else's message would
   * only need its id. Missing rather than forbidden, for the same reason as
   * `requireSession`.
   */
  async requireMessage(
    ctx: AgentSessionContext,
    messageId: string,
  ): Promise<AgentMessage> {
    const message = await this.prisma.agentMessage.findFirst({
      where: {
        id: messageId,
        supersededAt: null,
        session: {
          restaurantId: ctx.restaurantId,
          userId: ctx.userId,
          deletedAt: null,
        },
      },
    });
    if (!message) {
      throw new NotFoundException({
        code: 'MESSAGE_NOT_FOUND',
        message: 'That message is no longer part of this conversation.',
      });
    }
    return message;
  }

  /**
   * Retire a turn and everything after it.
   *
   * Flagged, not deleted: `AgentToolCall` cascades from `AgentMessage`, so a
   * hard delete would take the record of what the assistant actually changed in
   * the business along with the answer the operator disliked. Retrying an answer
   * is not authority to erase an audit trail.
   *
   * `messageCount` is deliberately left alone. It doubles as the `seq`
   * allocator, and decrementing it would hand the next turn a `seq` a superseded
   * row already holds — `@@unique([sessionId, seq])` would then reject the write
   * that regeneration exists to make.
   */
  async supersedeFrom(sessionId: string, fromSeq: number): Promise<number> {
    const { count } = await this.prisma.agentMessage.updateMany({
      where: { sessionId, seq: { gte: fromSeq }, supersededAt: null },
      data: { supersededAt: new Date() },
    });
    return count;
  }

  // ==================== branching ====================

  /**
   * Fork a thread at a message into a new one.
   *
   * Copies the transcript up to and including `messageId`, and nothing else.
   * `AgentToolCall` rows stay with the original: they record writes that
   * actually happened, and a fork has not done anything yet — copying them would
   * double-count every one of those writes in a tenant's audit query.
   *
   * `parts` is copied as stored, still encoded. Round-tripping it through
   * `decodeParts`/`encodeParts` would decrypt every tool payload into process
   * memory and re-encrypt it under a fresh IV to arrive at the same plaintext.
   */
  async fork(
    ctx: AgentSessionContext,
    sessionId: string,
    messageId: string,
    title?: string,
  ): Promise<AgentSessionDto> {
    const source = await this.requireSession(ctx, sessionId);
    const at = await this.requireMessage(ctx, messageId);
    if (at.sessionId !== source.id) {
      throw new NotFoundException({
        code: 'MESSAGE_NOT_FOUND',
        message: 'That message is not part of this conversation.',
      });
    }

    const messages = await this.prisma.agentMessage.findMany({
      where: { sessionId: source.id, supersededAt: null, seq: { lte: at.seq } },
      orderBy: { seq: 'asc' },
    });

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.agentSession.create({
        data: {
          restaurantId: ctx.restaurantId,
          userId: ctx.userId,
          title: title ?? source.title,
          providerSlug: source.providerSlug,
          modelId: source.modelId,
          messageCount: messages.length,
          lastMessageAt: new Date(),
        },
      });

      if (messages.length) {
        await tx.agentMessage.createMany({
          data: messages.map((m, index) => ({
            sessionId: created.id,
            role: m.role,
            parts: m.parts,
            // Renumbered from 1 rather than carried over. The source `seq`
            // values have gaps wherever a turn was superseded, and `seq` is also
            // what the message cursor pages on — a gap would page correctly but
            // put the fork's counter out of step with its own message count.
            seq: index + 1,
            promptTokens: m.promptTokens,
            completionTokens: m.completionTokens,
            latencyMs: m.latencyMs,
            modelId: m.modelId,
          })),
        });
      }

      return toSessionDto(created);
    });
  }

  // ==================== titling ====================

  /**
   * Store an auto-generated title, unless the operator already named the
   * thread. Never throws: a failed title is cosmetic, and the caller runs this
   * after the response has already been streamed.
   */
  async applyAutoTitle(sessionId: string, title: string): Promise<void> {
    const clean = normalizeTitle(title);
    if (!clean) return;

    try {
      // Conditional on `title: null` so a rename that landed while the title
      // was being generated wins — the operator's choice outranks the model's.
      await this.prisma.agentSession.updateMany({
        where: { id: sessionId, title: null },
        data: { title: clean },
      });
    } catch (err) {
      this.logger.warn(
        `Auto-title failed for session ${sessionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/**
 * A value for an optional Json column.
 *
 * `Prisma.DbNull` writes SQL NULL; a plain `null` would write the JSON value
 * `null`, which is a different thing and reads back as "the tool returned
 * null" rather than "nothing was recorded".
 */
function jsonOrNull(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === undefined || value === null
    ? Prisma.DbNull
    : (value as Prisma.InputJsonValue);
}

/**
 * Rows that sort strictly after `c` under `(pinned desc, lastMessageAt desc, id desc)`.
 *
 * Written out per case because Prisma's `BoolFilter` has no `lt` — booleans
 * only compare with `equals`. In Postgres `false < true`, so descending puts
 * the pinned group first: from inside it, the rest of that group follows, then
 * everything unpinned; from outside it, only unpinned rows remain.
 *
 * The `(lastMessageAt, id)` half is the usual tuple comparison spelled as an
 * OR, which is what makes the page boundary exact when two sessions share a
 * millisecond.
 */
function keysetAfter(c: SessionCursor): Prisma.AgentSessionWhereInput {
  const afterTuple: Prisma.AgentSessionWhereInput = {
    OR: [
      { lastMessageAt: { lt: c.lastMessageAt } },
      { lastMessageAt: c.lastMessageAt, id: { lt: c.id } },
    ],
  };

  return c.pinned
    ? { OR: [{ pinned: true, ...afterTuple }, { pinned: false }] }
    : { pinned: false, ...afterTuple };
}

/**
 * Models like to answer a "give me a title" prompt with a quoted phrase, a
 * trailing full stop, or a preamble. Strip the decoration rather than prompt
 * harder against it.
 */
/** Error name plus Prisma code; never the message, which can print arguments. */
function errorLabel(err: unknown): string {
  if (!(err instanceof Error)) return 'error';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${err.name} ${code}` : err.name;
}

export function normalizeTitle(raw: string): string | null {
  let title = raw.trim().split('\n')[0].trim();
  title = title.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  title = title.replace(/[.。]+$/, '').trim();
  if (!title) return null;
  return title.length > MAX_TITLE_LENGTH
    ? `${title.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
    : title;
}
