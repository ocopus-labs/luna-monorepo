import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import type { FeatureTier } from '@ocopus/domain';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { MailService } from 'src/modules/mail/mail.service';
import { DailySummarySettingsService } from './daily-summary-settings.service';
import { NotificationRecipientService } from './notification-recipient.service';
import { DailySummarySenderService } from './daily-summary-sender.service';
import {
  DailySummaryDataService,
  shiftDay,
} from './daily-summary-data.service';
import { DAILY_SUMMARY_COPY } from './daily-summary-copy';
import {
  CreateNotificationRecipientDto,
  DailySummaryPreviewQueryDto,
  DailySummaryPreviewResponseDto,
  DailySummarySettingsResponseDto,
  DailySummaryTestResponseDto,
  EligibleRecipientMembersResponseDto,
  NotificationRecipientResponseDto,
  NotificationRecipientsResponseDto,
  UpdateDailySummarySettingsDto,
  VerifyNotificationRecipientDto,
} from './dto/daily-summary.dto';

interface SummaryRequest {
  businessUser?: { role?: string; restaurant?: { tier?: FeatureTier } } | null;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/** How far back a preview may look (the finance range limit's spirit). */
const PREVIEW_MAX_DAYS = 92;

function actorOf(session: UserSession, req: SummaryRequest) {
  const agent = req.headers?.['user-agent'];
  return {
    userId: session.user.id,
    role: req.businessUser?.role,
    tier: req.businessUser?.restaurant?.tier ?? 'FREE',
    ipAddress: req.ip,
    userAgent: Array.isArray(agent) ? agent[0] : agent,
  };
}

/**
 * Settings › Notifications › Daily summary (restroiq-gaps-brief §1.7,
 * WA-03..WA-06). MANAGER and above only: the summary carries sales, so STAFF
 * get 403 here and never see the section (D-WA-3). Gated through the feature
 * registry: `daily-summary-email` (every plan) opens the routes;
 * WhatsApp-specific actions also need `daily-summary` (Starter and up),
 * checked in the service with `FEATURE_NOT_IN_PLAN`.
 */
@Controller('business/:businessId/notifications')
@RequireBusinessFeature('daily-summary', 'daily-summary-email')
@BusinessRoles(...MANAGERS)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class DailySummaryController {
  constructor(
    private readonly settings: DailySummarySettingsService,
    private readonly recipients: NotificationRecipientService,
    private readonly sender: DailySummarySenderService,
    private readonly data: DailySummaryDataService,
    private readonly mail: MailService,
  ) {}

  @Get('daily-summary')
  @ApiOkResponse({ type: DailySummarySettingsResponseDto })
  getSettings(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<DailySummarySettingsResponseDto> {
    return this.settings.get(businessId, actorOf(session, req));
  }

  @Put('daily-summary')
  @ApiOkResponse({ type: DailySummarySettingsResponseDto })
  updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateDailySummarySettingsDto,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<DailySummarySettingsResponseDto> {
    return this.settings.update(businessId, dto, actorOf(session, req));
  }

  /** The message for a day exactly as it would be sent (default yesterday). */
  @Get('daily-summary/preview')
  @ApiOkResponse({ type: DailySummaryPreviewResponseDto })
  async preview(
    @Param('businessId') businessId: string,
    @Query() query: DailySummaryPreviewQueryDto,
    @Session() session: UserSession,
  ): Promise<DailySummaryPreviewResponseDto> {
    const now = new Date();
    const b = await this.data.business(businessId, now);
    if (!b) throw new NotFoundException('Business not found');
    // In the caller's language, as they would receive it (i18n PR 5).
    const locale = await this.sender.localeFor(session.user.id, b.id);
    const buttonLabel = DAILY_SUMMARY_COPY[locale].templateButton;
    const today = formatDateOnlyInTz(now, b.timeZone);
    const day = query.day ?? shiftDay(today, -1);
    if (day >= today || day < shiftDay(today, -PREVIEW_MAX_DAYS)) {
      throw new BadRequestException({
        code: 'INVALID_DATE',
        message: `Pick a closed business day from the last ${PREVIEW_MAX_DAYS} days.`,
      });
    }
    const message = await this.sender.render(b, day, now, { locale });
    if (!message) {
      const open = await this.sender.render(b, day, now, {
        ignoreClosedDay: true,
        locale,
      });
      return {
        day,
        dayLabel: open.dayLabel,
        kind: 'closed',
        whatsappText: '',
        buttonLabel,
        lines: [],
        emailSubject: '',
        emailText: '',
        emailHtml: '',
      };
    }
    const email = this.mail.renderDailySummary(
      this.sender.emailFor(b, message),
    );
    return {
      day,
      dayLabel: message.dayLabel,
      kind: message.kind,
      whatsappText: message.text,
      buttonLabel,
      lines: message.lines,
      emailSubject: email.subject,
      emailText: email.text,
      emailHtml: email.html,
    };
  }

  /** Yesterday's summary to the caller's own recipient, now. 3 a day. */
  @Post('daily-summary/test')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOkResponse({ type: DailySummaryTestResponseDto })
  async test(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<DailySummaryTestResponseDto> {
    const b = await this.data.business(businessId);
    if (!b) throw new NotFoundException('Business not found');
    return this.sender.sendTest(b, session.user.id);
  }

  @Get('recipients')
  @ApiOkResponse({ type: NotificationRecipientsResponseDto })
  list(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<NotificationRecipientsResponseDto> {
    return this.recipients.list(businessId, actorOf(session, req));
  }

  /** Members who may receive it: MANAGER and above, and ACCOUNTANT. */
  @Get('recipients/members')
  @ApiOkResponse({ type: EligibleRecipientMembersResponseDto })
  async members(
    @Param('businessId') businessId: string,
    @Session() session: UserSession,
  ): Promise<EligibleRecipientMembersResponseDto> {
    return {
      members: await this.recipients.eligibleMembers(
        businessId,
        session.user.id,
      ),
    };
  }

  @Post('recipients')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkResponse({ type: NotificationRecipientResponseDto })
  async create(
    @Param('businessId') businessId: string,
    @Body() dto: CreateNotificationRecipientDto,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<NotificationRecipientResponseDto> {
    return {
      recipient: await this.recipients.create(
        businessId,
        dto,
        actorOf(session, req),
      ),
    };
  }

  @Post('recipients/:recipientId/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkResponse({ type: NotificationRecipientResponseDto })
  async verify(
    @Param('businessId') businessId: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Body() dto: VerifyNotificationRecipientDto,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<NotificationRecipientResponseDto> {
    return {
      recipient: await this.recipients.verify(
        businessId,
        recipientId,
        dto.code,
        actorOf(session, req),
      ),
    };
  }

  @Post('recipients/:recipientId/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: NotificationRecipientResponseDto })
  async resend(
    @Param('businessId') businessId: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<NotificationRecipientResponseDto> {
    return {
      recipient: await this.recipients.resend(
        businessId,
        recipientId,
        actorOf(session, req),
      ),
    };
  }

  @Delete('recipients/:recipientId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('businessId') businessId: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Session() session: UserSession,
    @Req() req: SummaryRequest,
  ): Promise<void> {
    await this.recipients.remove(
      businessId,
      recipientId,
      actorOf(session, req),
    );
  }
}
