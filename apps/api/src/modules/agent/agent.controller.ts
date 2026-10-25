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
  Put,
  Query,
  Res,
  ServiceUnavailableException,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  CurrentBusinessUser,
  AllowGraceWrites,
  RequireBusinessFeature,
  UserSession,
  type RequestBusinessUser,
} from 'src/lib/common';
import {
  AGENT_MANAGE_ROLES,
  AGENT_ROLES,
  TIER_ORDER,
  USER_ROLES,
  getFeatureBySlug,
  graceReadOnlyScopes,
  type FeatureTier,
} from '@ocopus/domain';
import {
  AiProviderService,
  FAKE_PROVIDER_SLUG,
  PROVIDERS_BY_SLUG,
} from 'src/modules/ai';
import { aiTenantEnabled, gateProviders } from 'src/lib/ai/ai-tenant-gate';
import { AgentConsentService } from './agent-consent.service';
import { validateUserParts } from './agent-history';
import { AgentChatService } from './agent-chat.service';
import { AgentToolsService } from './agent-tools.service';
import { AgentUsageService } from './agent-usage.service';
import {
  AgentAllowanceService,
  quotaAudienceOf,
} from './agent-allowance.service';
import { AgentSettingsService } from './agent-settings.service';
import { AgentRoleGuard } from './agent-role.guard';
import { allowanceTimezone } from './allowance-period';
import {
  AgentSessionService,
  type AgentSessionContext,
} from './agent-session.service';
import { resolveToolApprovalSecret } from './tool-approval-secret';
import { AgentFeedbackService } from './agent-feedback.service';
import {
  AgentChatDto,
  AgentConsentDto,
  BranchSessionDto,
  CreateSessionDto,
  GetSessionDto,
  ListSessionsDto,
  MessageFeedbackDto,
  UpdateAgentSettingsDto,
  UpdateSessionDto,
  UsageQueryDto,
} from './dto';

/**
 * Who may use the assistant and who carries its bill: `AGENT_ROLES` and
 * `AGENT_MANAGE_ROLES` from `@ocopus/domain` (BE-AI-17), so the web's nav
 * entry and these guards read one list. ACCOUNTANT is in neither.
 */
const MANAGE_ROLES: readonly string[] = AGENT_MANAGE_ROLES;

/** Whether the caller is shown owner actions (Features, plans, billing). */
function canManageOf(membership: RequestBusinessUser): boolean {
  return MANAGE_ROLES.includes(membership.role);
}

/** The entitled tier the guard attached (`resolveEntitlement`, cached). */
function planTierOf(membership: RequestBusinessUser): FeatureTier {
  const restaurant = membership.business as { tier?: FeatureTier } | undefined;
  return restaurant?.tier ?? 'FREE';
}

/**
 * The business's enabled features, as BusinessAccessGuard attached them, so
 * the tool surface drops scopes for disabled features (AI-04). Undefined when
 * the guard attached nothing, which keeps the full surface.
 */
/** The feature grace expiry the guard attached, if any (L3). */
function graceExpiryOf(membership: RequestBusinessUser): Date | string | null {
  const restaurant = membership.business as
    { featureGraceExpiresAt?: Date | string | null } | undefined;
  return restaurant?.featureGraceExpiresAt ?? null;
}

/** RX-08: the business kind from the guard's cached state (absent = store). */
function businessKindOf(membership: RequestBusinessUser): string | null {
  const restaurant = membership.business as
    { businessKind?: unknown } | undefined;
  return typeof restaurant?.businessKind === 'string'
    ? restaurant.businessKind
    : null;
}

function enabledFeaturesOf(
  membership: RequestBusinessUser,
): string[] | undefined {
  const restaurant = membership.business as
    { enabledFeatures?: unknown } | undefined;
  return Array.isArray(restaurant?.enabledFeatures)
    ? (restaurant.enabledFeatures as string[])
    : undefined;
}

@Controller('business/:businessId/agent')
@RequireBusinessFeature('ai-assistant')
// Feature grace makes *other* extras read-only; the assistant's own POSTs
// (a question, consent, a rename) are not business writes. What it may change
// is narrowed by the tool surface instead (`deriveAgentAccess` keeps reads
// only for gated scopes, reported as `status.writes`). When the assistant
// itself has dropped off the plan the guard still refuses every write, and
// `/status` says so up front (`FEATURE_GRACE_READONLY`).
@AllowGraceWrites()
// BE-AI-06: the owner's per-business role switch, after the global guards.
@UseGuards(AgentRoleGuard)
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
    private readonly consent: AgentConsentService,
    private readonly allowance: AgentAllowanceService,
    private readonly settings: AgentSettingsService,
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
    const canManage = canManageOf(membership);
    // Compliance PR-1 kill switch: switched off on the server for this
    // business, or no enabled provider is named in the privacy notice.
    if (
      !aiTenantEnabled(businessId) ||
      !gateProviders(businessId, await this.providers.getUsableProviders())
        .length
    ) {
      return {
        ready: false,
        code: 'ASSISTANT_NOT_AVAILABLE',
        message:
          'The assistant is not available for this business yet: it stays off until the AI services it uses are named in the privacy notice.',
        canManage,
      };
    }
    const usable = await this.settings.usableProviders(businessId);
    if (!usable.length) {
      return {
        ready: false,
        code: 'NO_PROVIDER',
        message:
          'No AI provider is enabled. A platform administrator must enable one.',
        canManage,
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
        canManage,
      };
    }

    // A cache hit against the membership the guard already resolved — no
    // query at all. Until B2 this opened a full MCP session: an HTTP loopback,
    // a transport and a tool discovery round trip, purely to learn a number.
    const graceExpiry = graceExpiryOf(membership);
    // Downgraded below the assistant's tier, still in grace: history stays
    // readable but nothing can be sent (the feature guard 403s every write).
    // Said here so the composer is disabled before the first refused send
    // (PRD 15 AI-FR-04).
    if (
      writesOf(graceExpiry) === 'grace_readonly' &&
      !tierGrantsAssistant(planTierOf(membership))
    ) {
      return {
        ready: false,
        code: 'FEATURE_GRACE_READONLY',
        message:
          "The business's plan no longer includes the assistant. Conversations stay readable until the grace period ends.",
        canManage,
      };
    }
    const surface = this.tools.describe(
      membership.role,
      membership.permissions,
      enabledFeaturesOf(membership),
      graceExpiry,
      businessKindOf(membership),
    );
    if (surface.toolCount === 0) {
      return {
        ready: false,
        code: 'NO_TOOLS',
        message:
          'Your role does not grant access to any assistant tools. Ask an owner or manager to change your role.',
        canManage,
      };
    }

    const [quota, locale, consent] = await Promise.all([
      this.allowance.quota(
        businessId,
        session.user.id,
        quotaAudienceOf(membership.role, canManage),
      ),
      this.sessions.businessLocale(businessId),
      this.consent.state(
        businessId,
        session.user.id,
        usable.map((p) => p.slug),
      ),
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
      // v1.8 (BE-AI-05): the business allowance, trimmed to the caller's role,
      // and the caller's own daily limit when one applies.
      quota,
      // BE-AI-04. In feature grace the tool surface keeps reads only
      // (`deriveAgentAccess`), so say so up front: the composer stays usable
      // for questions and the UI can explain that changes are paused before
      // the first refused write.
      writes: writesOf(graceExpiry),
      planTier: planTierOf(membership),
      canManage,
      // BE-AI-03. Read with status so a second device asks nothing once the
      // first has acknowledged.
      consent,
    };
  }

  /**
   * Acknowledge the data disclosure (BE-AI-03). The body echoes the version
   * and providers `status.consent` named; a stale echo is a 409 so nobody
   * agrees to text they were not shown.
   */
  @Post('consent')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...AGENT_ROLES)
  async acknowledgeConsent(
    @Param('businessId') businessId: string,
    @Body() dto: AgentConsentDto,
    @Session() session: UserSession,
  ) {
    const usable = await this.settings.usableProviders(businessId);
    if (!usable.length) {
      throw new ServiceUnavailableException({
        code: 'NO_PROVIDER',
        message:
          'No AI provider is enabled, so there is nothing to agree to yet.',
      });
    }
    return this.consent.acknowledge(
      businessId,
      session.user.id,
      { version: dto.version, providers: dto.providers },
      usable.map((p) => p.slug),
    );
  }

  private async settingsView(businessId: string) {
    const [settings, providers, allowance, usable] = await Promise.all([
      this.settings.get(businessId),
      this.settings.providerChoices(businessId),
      this.allowance.planAllowance(businessId),
      this.settings.usableProviders(businessId),
    ]);
    const memberIds = await this.settings.memberIds(businessId, settings);
    const acknowledged = await this.consent.acknowledgedCount(
      businessId,
      usable.map((p) => p.slug),
      memberIds,
    );
    return {
      dailyLimitPerPerson: settings.dailyLimitPerPerson,
      roles: settings.roles,
      disabledProviders: settings.disabledProviders,
      version: settings.version,
      providers,
      allowance,
      consent: { acknowledged, people: memberIds.length },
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
    if (dto.scope === 'business' && !MANAGE_ROLES.includes(membership.role)) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message:
          'Only an owner can see the whole business usage. Your own is available without the scope.',
      });
    }

    const { timezone } = await this.sessions.businessLocale(businessId);
    const [report, quota] = await Promise.all([
      // The allowance's zone (IST fallback), so the days line up with the
      // ones the per-person limit and the reservations were charged to.
      this.usage.range(
        businessId,
        session.user.id,
        dto,
        allowanceTimezone(timezone),
      ),
      this.allowance.quota(
        businessId,
        session.user.id,
        quotaAudienceOf(membership.role, canManageOf(membership)),
      ),
    ]);
    return { ...report, quota };
  }

  // ==================== settings (owners) ====================

  /**
   * Features › Assistant (BE-AI-06, BE-AI-10, brief §5.11): the per-person
   * daily limit, which roles may use it, provider opt-outs, the plan's
   * allowance and how many people have acknowledged the disclosure.
   */
  @Get('settings')
  // Spelled out (= AGENT_MANAGE_ROLES): the capability generator reads the
  // decorator statically and cannot evaluate a `readonly UserRole[]`.
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async getSettings(@Param('businessId') businessId: string) {
    return this.settingsView(businessId);
  }

  @Put('settings')
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
  )
  async updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateAgentSettingsDto,
    @Session() session: UserSession,
  ) {
    let disabledProviders = dto.disabledProviders;
    if (disabledProviders) {
      // A slug the registry never heard of would sit in settings meaning
      // nothing. Validated against the registry, not the usable list: a
      // provider the platform has switched off for now is still a real one.
      const unknown = disabledProviders.filter((s) => !isKnownProvider(s));
      if (unknown.length) {
        throw new BadRequestException({
          code: 'BAD_REQUEST',
          message: `Unknown AI provider: ${unknown.join(', ')}.`,
        });
      }
      // The form only shows the providers usable now; an opt-out from one
      // the platform has paused is kept, so it holds when that one returns.
      const usable = new Set(
        (await this.providers.getUsableProviders()).map((p) => p.slug),
      );
      const current = await this.settings.get(businessId);
      disabledProviders = [
        ...new Set([
          ...disabledProviders,
          ...current.disabledProviders.filter((s) => !usable.has(s)),
        ]),
      ];
    }
    await this.settings.update(businessId, session.user.id, {
      ...dto,
      ...(disabledProviders ? { disabledProviders } : {}),
    });
    return this.settingsView(businessId);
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
    if (!dto.message && !dto.regenerateFromMessageId && !dto.approvals) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message:
          'Send a message, a regenerateFromMessageId, both to edit and resend, or approvals.',
      });
    }
    // An approval continuation is the answers and nothing else (v1.7): mixing
    // it with a new question would make "which turn did the approval belong
    // to" depend on ordering the client controls.
    if (dto.approvals && (dto.message || dto.regenerateFromMessageId)) {
      throw new BadRequestException({
        code: 'BAD_REQUEST',
        message: 'Send approvals on their own, without a message.',
      });
    }

    // BE-AI-02 / AI-14: a user turn is text, size-capped, and nothing else.
    // `role: 'assistant'` was the v1.6 approval channel, through which a
    // client could hand back a fabricated tool result; it is refused outright.
    const userParts = dto.message ? checkUserMessage(dto.message) : undefined;

    try {
      await this.chat.stream(
        {
          userId: context.userId,
          businessId: context.businessId,
          sessionId,
          ...(userParts
            ? { message: { role: 'user' as const, parts: userParts } }
            : {}),
          ...(dto.approvals
            ? {
                approvals: dto.approvals.map((a) => ({
                  toolCallId: a.toolCallId,
                  approved: a.approved,
                })),
              }
            : {}),
          regenerateFromMessageId: dto.regenerateFromMessageId,
          providerSlug: dto.providerSlug,
          membership: {
            role: membership.role,
            permissions: membership.permissions ?? [],
            enabledFeatures: enabledFeaturesOf(membership),
            featureGraceExpiresAt: graceExpiryOf(membership),
            businessKind: businessKindOf(membership),
          },
        },
        res,
      );
    } catch (err) {
      if (res.headersSent) {
        // The stream already started; the client sees the truncation. Logging
        // is all that's left — writing a JSON error now would corrupt it.
        // Name only: the message can quote the prompt (customer data).
        this.logger.error(
          `Chat stream failed mid-flight: ${err instanceof Error ? err.name : 'error'}`,
        );
        res.end();
        return;
      }
      throw err;
    }
  }
}

/**
 * `allowed`, or `grace_readonly` while any feature-gated scope is limited to
 * reads — the same test `deriveAgentAccess` applies to the tool surface.
 * `loyalty` stands in for "a gated scope": every gated scope shares the one
 * business-wide grace expiry, so if one is read-only, all are.
 */
export function writesOf(
  graceExpiry: Date | string | null,
  now = new Date(),
): 'allowed' | 'grace_readonly' {
  return graceReadOnlyScopes(['loyalty'], graceExpiry, now).length
    ? 'grace_readonly'
    : 'allowed';
}

/** A provider slug the platform knows (the registry, or the dev fake). */
export function isKnownProvider(slug: string): boolean {
  return PROVIDERS_BY_SLUG.has(slug) || slug === FAKE_PROVIDER_SLUG;
}

/** Whether a plan tier includes the assistant (`ai-assistant` minimumTier). */
export function tierGrantsAssistant(tier: FeatureTier): boolean {
  const minimum = getFeatureBySlug('ai-assistant')?.minimumTier ?? 'PRO';
  return (TIER_ORDER[tier] ?? 0) >= (TIER_ORDER[minimum] ?? 0);
}

/** Validate a user turn, or refuse it with `INVALID_MESSAGE_PARTS`. */
export function checkUserMessage(message: {
  role: string;
  parts: unknown[];
}): { type: 'text'; text: string }[] {
  if (message.role !== 'user') {
    throw new BadRequestException({
      code: 'INVALID_MESSAGE_PARTS',
      message:
        'Only a user message can be sent. Answer an approval with approvals: [{ toolCallId, approved }].',
    });
  }
  const checked = validateUserParts(message.parts);
  if ('reason' in checked) {
    throw new BadRequestException({
      code: 'INVALID_MESSAGE_PARTS',
      message: checked.reason,
    });
  }
  return checked.parts;
}

function ctx(businessId: string, session: UserSession): AgentSessionContext {
  return { businessId, userId: session.user.id };
}
