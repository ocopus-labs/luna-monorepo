import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { Sanitize, UserSession } from 'src/lib/common';
import { NotificationRecipientService } from './notification-recipient.service';
import {
  AccountSummarySubscriptionDto,
  AccountSummarySubscriptionsResponseDto,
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
}
