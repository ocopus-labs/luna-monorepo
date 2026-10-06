import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Patch,
  Query,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  CurrentBusinessUser,
  RequireBusinessFeature,
  UserSession,
  type RequestBusinessUser,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { AiProviderService } from 'src/modules/ai/ai-provider.service';
import { AgentChatService } from './agent-chat.service';
import { AgentToolsService } from './agent-tools.service';
import { AgentUsageService } from './agent-usage.service';
import {
  AgentSessionService,
  type AgentSessionContext,
} from './agent-session.service';
import { resolveToolApprovalSecret } from './tool-approval-secret';
import { AgentFeedbackService } from './agent-feedback.service';
import {
  AgentChatDto,
  BranchSessionDto,
  CreateSessionDto,
  GetSessionDto,
  ListSessionsDto,
  MessageFeedbackDto,
  UpdateSessionDto,
  UsageQueryDto,
} from './dto';

/**
 * Roles allowed to use the assistant.
 *
 * VIEWER is excluded throughout: the assistant's whole surface is tool calls
 * against live business data, and a read-only role has no business initiating
 * them even for reads — the same session can escalate into a write with one
 * approval click.
 */
const AGENT_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
] as const;

/**
 * Roles that may read the whole business's assistant usage.
 *
 * The bill-payers. A manager can see what they themselves spent — that is the
 * default scope — but the business-wide figure is a commercial number, and the
 * panel it feeds sits next to the subscription.
 */
const USAGE_BUSINESS_SCOPE_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
];

/**
 * The business's enabled features, as BusinessAccessGuard attached them, so
 * the tool surface drops scopes for disabled features (AI-04). Undefined when
 * the guard attached nothing, which keeps the full surface.
 */
/** The feature grace expiry the guard attached, if any (L3). */
function graceExpiryOf(membership: RequestBusinessUser): Date | string | null {
  const restaurant = membership.restaurant as
    { featureGraceExpiresAt?: Date | string | null } | undefined;
  return restaurant?.featureGraceExpiresAt ?? null;
}

function enabledFeaturesOf(
  membership: RequestBusinessUser,
): string[] | undefined {
  const restaurant = membership.restaurant as
    { enabledFeatures?: unknown } | undefined;
  return Array.isArray(restaurant?.enabledFeatures)
    ? (restaurant.enabledFeatures as string[])
    : undefined;
}

@Controller('business/:businessId/agent')
@RequireBusinessFeature('ai-assistant')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(
    private readonly sessions: AgentSessionService,
    private readonly chat: AgentChatService,
    private readonly tools: AgentToolsService,
    private readonly usage: AgentUsageService,
    private readonly feedback: AgentFeedbackService,
    private readonly providers: AiProviderService,
  ) {}

  // ==================== readiness ====================

  /**
   * Whether the assistant is usable for this business, and why not if it
   * isn't. Lets the UI show a setup prompt instead of opening a composer that
   * will fail on the first message.
   */
  @Get('status')
  @BusinessRoles(...AGENT_ROLES)
  async status(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    const usable = await this.providers.getUsableProviders();
    if (!usable.length) {
      return {
        ready: false,
        code: 'NO_PROVIDER',
        message:
          'No AI provider is enabled. A platform administrator must enable one.',
      };
    }

    // Checked here as well as in the stream, so a misconfigured deployment
    // shows a setup prompt instead of letting the operator type a message and
    // watch it fail.
    try {
      resolveToolApprovalSecret();
    } catch {
      return {
        ready: false,
        code: 'NO_APPROVAL_SECRET',
        message:
          'The assistant is not fully configured. A platform administrator must set AI_TOOL_APPROVAL_SECRET.',
      };
    }

    // A cache hit against the membership the guard already resolved — no
    // query at all. Until B2 this opened a full MCP session: an HTTP loopback,
    // a transport and a tool discovery round trip, purely to learn a number.
    const surface = this.tools.describe(
      membership.role,
      membership.permissions,
      enabledFeaturesOf(membership),
      graceExpiryOf(membership),
    );
    if (surface.toolCount === 0) {
      return {
        ready: false,
        code: 'NO_TOOLS',
        message:
          'Your role does not grant access to any assistant tools. Ask an owner or manager to change your role.',
      };
    }

    const [quota, locale] = await Promise.all([
      this.usage.summary(businessId, session.user.id),
      this.sessions.businessLocale(businessId),
    ]);

    return {
      ready: true,
      toolCount: surface.toolCount,
      providers: usable.map((p) => ({ slug: p.slug, label: p.label })),
      defaultProviderSlug: usable[0].slug,
      // How to render the numbers the tools return. Sent from here rather than
      // read off the page's business context because the floating panel mounts
      // outside any route that loads one, and a table of amounts formatted in
      // the wrong currency is worse than no table.
      locale,
      ...(quota ? { quota } : {}),
    };
  }

  // ==================== sessions ====================

  @Post('sessions')
  @BusinessRoles(...AGENT_ROLES)
  async createSession(
    @Param('businessId') businessId: string,
    @Body() dto: CreateSessionDto,
    @Session() session: UserSession,
  ) {
    return this.sessions.create(ctx(businessId, session), dto);
  }

  @Get('sessions')
  @BusinessRoles(...AGENT_ROLES)
  async listSessions(
    @Param('businessId') businessId: string,
    @Query() dto: ListSessionsDto,
    @Session() session: UserSession,
  ) {
    return this.sessions.list(ctx(businessId, session), dto);
  }

  @Get('sessions/:sessionId')
  @BusinessRoles(...AGENT_ROLES)
  async getSession(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Query() dto: GetSessionDto,
    @Session() session: UserSession,
  ) {
    return this.sessions.get(ctx(businessId, session), sessionId, dto);
  }

  @Patch('sessions/:sessionId')
  @BusinessRoles(...AGENT_ROLES)
  async updateSession(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: UpdateSessionDto,
    @Session() session: UserSession,
  ) {
    return this.sessions.update(ctx(businessId, session), sessionId, dto);
  }

  @Delete('sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(...AGENT_ROLES)
  async deleteSession(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Session() session: UserSession,
  ) {
    await this.sessions.remove(ctx(businessId, session), sessionId);
  }

  /**
   * Fork a thread at a message.
   *
   * The alternative to regenerating: rather than replacing the answer in front
   * of you, keep it and take the conversation somewhere else from that point.
   */
  @Post('sessions/:sessionId/branch')
  @BusinessRoles(...AGENT_ROLES)
  async branchSession(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: BranchSessionDto,
    @Session() session: UserSession,
  ) {
    return this.sessions.fork(
      ctx(businessId, session),
      sessionId,
      dto.messageId,
      dto.title,
    );
  }

  // ==================== feedback & usage ====================

  /**
   * Rate an answer. Idempotent per operator — the thumb is a toggle, and a
   * double-click must not leave two rows behind.
   */
  @Post('messages/:messageId/feedback')
  @HttpCode(HttpStatus.NO_CONTENT)
  @BusinessRoles(...AGENT_ROLES)
  async rateMessage(
    @Param('businessId') businessId: string,
    @Param('messageId') messageId: string,
    @Body() dto: MessageFeedbackDto,
    @Session() session: UserSession,
  ) {
    await this.feedback.rate(ctx(businessId, session), messageId, dto);
  }

  /**
   * What the assistant has consumed, by business-local day.
   *
   * Defaults to the caller's own usage. `scope=business` is the commercial
   * number and is refused to the roles that do not carry the bill — checked
   * here rather than in the service so the authorisation decision sits next to
   * the `@BusinessRoles` guard that frames it.
   */
  @Get('usage')
  @BusinessRoles(...AGENT_ROLES)
  async getUsage(
    @Param('businessId') businessId: string,
    @Query() dto: UsageQueryDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
  ) {
    if (
      dto.scope === 'business' &&
      !USAGE_BUSINESS_SCOPE_ROLES.includes(membership.role)
    ) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message:
          'Only an owner can see the whole business usage. Your own is available without the scope.',
      });
    }

    const { timezone } = await this.sessions.businessLocale(businessId);
    return this.usage.range(businessId, session.user.id, dto, timezone);
  }

  // ==================== chat ====================

  /**
   * Streaming chat. Writes a UI message stream directly to the response, so
   * `@Res()` is used and Nest's own serialization is bypassed.
   *
   * The body carries only the new message — history is loaded server-side, so
   * a client cannot contribute prior assistant turns or fabricated tool
   * results to steer the model.
   */
  @Post('sessions/:sessionId/chat')
  @BusinessRoles(...AGENT_ROLES)
  async chatStream(
    @Param('businessId') businessId: string,
    @Param('sessionId') sessionId: string,
    @Body() dto: AgentChatDto,
    @Session() session: UserSession,
    @CurrentBusinessUser() membership: RequestBusinessUser,
    @Res() res: Response,
  ) {
    const context = ctx(businessId, session);
    // Ownership is proven before anything expensive happens, and a session
    // belonging to another operator surfaces as 404 rather than 403 — a 403
    // would confirm the id exists.
    await this.sessions.requireSession(context, sessionId);

    // Neither field is required on its own, so the combination is checked here
    // rather than by a decorator. Both together is the edit-and-resend case and
    // is legitimate; neither is a client that sent an empty body, which would
    // otherwise re-run the last turn — a surprising thing to do by accident.
    if (!dto.message && !dto.regenerateFromMessageId) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message:
          'Send a message, a regenerateFromMessageId, or both to edit and resend.',
      });
    }

    try {
      await this.chat.stream(
        {
          userId: context.userId,
          restaurantId: context.restaurantId,
          sessionId,
          ...(dto.message
            ? {
                message: {
                  role: dto.message.role,
                  parts: dto.message.parts,
                },
              }
            : {}),
          regenerateFromMessageId: dto.regenerateFromMessageId,
          providerSlug: dto.providerSlug,
          membership: {
            role: membership.role,
            permissions: membership.permissions ?? [],
            enabledFeatures: enabledFeaturesOf(membership),
            featureGraceExpiresAt: graceExpiryOf(membership),
          },
        },
        res,
      );
    } catch (err) {
      if (res.headersSent) {
        // The stream already started; the client sees the truncation. Logging
        // is all that's left — writing a JSON error now would corrupt it.
        this.logger.error(
          `Chat stream failed mid-flight: ${(err as Error).message}`,
        );
        res.end();
        return;
      }
      throw err;
    }
  }
}

function ctx(businessId: string, session: UserSession): AgentSessionContext {
  return { restaurantId: businessId, userId: session.user.id };
}
