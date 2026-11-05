import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  ActorThrottle,
  AllowAnonymous,
  BusinessRoles,
  Sanitize,
  TOKEN_TRACKER_THROTTLE,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { DuesReminderService } from './dues-reminder.service';
import { StatementLinkService } from './statement-link.service';
import type { ReceivableActor } from './receivables.service';
import {
  DuesReminderLogDto,
  DuesReminderPreviewDto,
  DuesReminderSelectionDto,
  DuesReminderSendResponseDto,
  DuesReminderSettingsResponseDto,
  PublicStatementDto,
  UpdateDuesReminderSettingsDto,
} from './dto/dues-reminder.dto';

/** Spelled out: the capability generator reads these statically. */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * Sends per signed-in user and business: a bulk send is up to 100 customers,
 * so a few a minute is plenty and keeps a stuck button from spamming them.
 */
const SEND_THROTTLE = {
  scope: 'receivables-dues-reminders',
  limits: {
    minute: { ttl: 60_000, limit: 6 },
    hour: { ttl: 3_600_000, limit: 60 },
  },
};
const PREVIEW_THROTTLE = {
  scope: 'receivables-dues-preview',
  limits: { minute: { ttl: 60_000, limit: 30 } },
};

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ReqLike): ReceivableActor => ({
  userId: session.user.id,
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Dues reminders (RX-69, retail-erp-plan §9 K1): from Finance › Receivables,
 * send a customer their statement link by hand (preview first), read a
 * customer's reminder log, and set the schedule (off by default). The
 * bookkeeping roles (MANAGER+ and ACCOUNTANT) read and send; only MANAGER+
 * change the schedule. STAFF never (money). Online only.
 */
@Controller('business/:businessId/receivables')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class DuesReminderController {
  constructor(private readonly reminders: DuesReminderService) {}

  @Get('reminders/settings')
  @ApiOkResponse({ type: DuesReminderSettingsResponseDto })
  settings(
    @Param('businessId') businessId: string,
  ): Promise<DuesReminderSettingsResponseDto> {
    return this.reminders.getSettings(businessId);
  }

  @Put('reminders/settings')
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: DuesReminderSettingsResponseDto })
  updateSettings(
    @Param('businessId') businessId: string,
    @Body() dto: UpdateDuesReminderSettingsDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<DuesReminderSettingsResponseDto> {
    return this.reminders.updateSettings(
      businessId,
      dto,
      actorOf(session, req),
    );
  }

  /** What would go to whom (masked hints only), and the message itself. */
  @Post('reminders/preview')
  @HttpCode(HttpStatus.OK)
  @ActorThrottle(PREVIEW_THROTTLE)
  @ApiOkResponse({ type: DuesReminderPreviewDto })
  preview(
    @Param('businessId') businessId: string,
    @Body() dto: DuesReminderSelectionDto,
  ): Promise<DuesReminderPreviewDto> {
    return this.reminders.preview(businessId, dto.customerIds);
  }

  @Post('reminders')
  @HttpCode(HttpStatus.OK)
  @ActorThrottle(SEND_THROTTLE)
  @ApiOkResponse({ type: DuesReminderSendResponseDto })
  send(
    @Param('businessId') businessId: string,
    @Body() dto: DuesReminderSelectionDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<DuesReminderSendResponseDto> {
    return this.reminders.sendManual(
      businessId,
      dto.customerIds,
      actorOf(session, req),
    );
  }

  @Get('customers/:customerId/reminders')
  @ApiOkResponse({ type: DuesReminderLogDto })
  log(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ): Promise<DuesReminderLogDto> {
    return this.reminders.log(businessId, customerId);
  }
}

/**
 * The customer's statement behind its link (`/s/<token>`, RX-69): no
 * session, only the signed token (32 random bytes; the stored SHA-256 is
 * looked up). Throttled per IP + link and per IP; every miss is the same
 * 404, so links can't be probed or walked. Under `public/` so the guest
 * host's proxy forwards it.
 */
@Controller('public')
@AllowAnonymous()
export class StatementPublicController {
  constructor(private readonly links: StatementLinkService) {}

  @Get('statement/:token')
  @Throttle(TOKEN_TRACKER_THROTTLE)
  @ApiOkResponse({ type: PublicStatementDto })
  statement(@Param('token') token: string): Promise<PublicStatementDto> {
    return this.links.publicView(token.slice(0, 64));
  }
}
