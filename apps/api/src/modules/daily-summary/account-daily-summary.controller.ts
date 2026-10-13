import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Body,
  Param,
  ParseUUIDPipe,
  Post,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Session } from '@thallesp/nestjs-better-auth';
import { Sanitize, UserSession } from 'src/lib/common';
import { NotificationRecipientService } from './notification-recipient.service';
import {
  AccountSummarySubscriptionDto,
  AccountSummarySubscriptionsResponseDto,
  AddMySummaryNumberDto,
  VerifyNotificationRecipientDto,
} from './dto/daily-summary.dto';

/**
 * Account › Notifications › "Daily summaries you receive" (§1.8): the
 * signed-in user's own recipient rows across businesses, and Stop (the same
 * `stopped` state as STOP on WhatsApp). Not business-scoped: every query is
 * keyed on the session's user id, so nobody can read or stop anyone else's.
 */
@Controller('account/notifications/daily-summaries')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
export class AccountDailySummaryController {
  constructor(private readonly recipients: NotificationRecipientService) {}

  @Get()
  @ApiOkResponse({ type: AccountSummarySubscriptionsResponseDto })
  async list(
    @Session() session: UserSession,
  ): Promise<AccountSummarySubscriptionsResponseDto> {
    return { subscriptions: await this.recipients.listMine(session.user.id) };
  }

  @Post(':recipientId/stop')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AccountSummarySubscriptionDto })
  stop(
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Session() session: UserSession,
  ): Promise<AccountSummarySubscriptionDto> {
    return this.recipients.stopMine(session.user.id, recipientId);
  }

  /**
   * The member adds their own WhatsApp number (an `invited` row, or a new
   * one); a code goes to it. Only this session can confirm it.
   */
  @Post(':recipientId/number')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOkResponse({ type: AccountSummarySubscriptionDto })
  addNumber(
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Body() dto: AddMySummaryNumberDto,
    @Session() session: UserSession,
  ): Promise<AccountSummarySubscriptionDto> {
    return this.recipients.addMyNumber(
      session.user.id,
      recipientId,
      dto.address,
    );
  }

  @Post(':recipientId/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOkResponse({ type: AccountSummarySubscriptionDto })
  verify(
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Body() dto: VerifyNotificationRecipientDto,
    @Session() session: UserSession,
  ): Promise<AccountSummarySubscriptionDto> {
    return this.recipients.verifyMine(session.user.id, recipientId, dto.code);
  }

  @Post(':recipientId/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AccountSummarySubscriptionDto })
  resend(
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
    @Session() session: UserSession,
  ): Promise<AccountSummarySubscriptionDto> {
    return this.recipients.resendMine(session.user.id, recipientId);
  }
}
