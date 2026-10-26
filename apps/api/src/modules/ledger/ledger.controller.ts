import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  BusinessRoles,
  RequireBusinessFeature,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  LedgerAccountListResponseDto,
  LedgerAsOfQueryDto,
  LedgerDayBookQueryDto,
  LedgerDayBookResponseDto,
  LedgerRangeQueryDto,
  LedgerStatementQueryDto,
  LedgerStatementResponseDto,
  PeriodLockResponseDto,
  ProfitAndLossResponseDto,
  SetPeriodLockDto,
  TrialBalanceResponseDto,
} from './dto/ledger.dto';
import { LedgerService } from './ledger.service';

/**
 * Books readers: MANAGER+ and the accountant (finance-brief roles). STAFF
 * never sees money totals (staff-sees-only-accessible).
 */
export const LEDGER_READERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.ACCOUNTANT,
] as const;

/** Closing the books: the owner side and the accountant (not a manager). */
export const LEDGER_CLOSERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.ACCOUNTANT,
] as const;

/**
 * RX-28 books API (retail-erp-plan §6 Lane E): chart of accounts, day book,
 * ledger statement, trial balance, profit and loss, period lock. Gated by
 * `accounting-ledgers` (PRO, §8 Q8), which stays `backed: false` until the
 * RX-30 screens ship, so these answer 403 `FEATURE_DISABLED` until then.
 * The journal itself is projected for every business regardless.
 */
@Controller('business/:businessId/ledger')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@RequireBusinessFeature('accounting-ledgers')
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  @Get('accounts')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: LedgerAccountListResponseDto })
  accounts(
    @Param('businessId') businessId: string,
  ): Promise<LedgerAccountListResponseDto> {
    return this.ledger.accounts(businessId);
  }

  @Get('day-book')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: LedgerDayBookResponseDto })
  dayBook(
    @Param('businessId') businessId: string,
    @Query() q: LedgerDayBookQueryDto,
  ): Promise<LedgerDayBookResponseDto> {
    return this.ledger.dayBook(businessId, q);
  }

  @Get('accounts/:accountId/statement')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: LedgerStatementResponseDto })
  statement(
    @Param('businessId') businessId: string,
    @Param('accountId') accountId: string,
    @Query() q: LedgerStatementQueryDto,
  ): Promise<LedgerStatementResponseDto> {
    return this.ledger.statement(businessId, accountId, q);
  }

  @Get('trial-balance')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: TrialBalanceResponseDto })
  trialBalance(
    @Param('businessId') businessId: string,
    @Query() q: LedgerAsOfQueryDto,
  ): Promise<TrialBalanceResponseDto> {
    return this.ledger.trialBalance(businessId, q);
  }

  @Get('profit-and-loss')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: ProfitAndLossResponseDto })
  profitAndLoss(
    @Param('businessId') businessId: string,
    @Query() q: LedgerRangeQueryDto,
  ): Promise<ProfitAndLossResponseDto> {
    return this.ledger.profitAndLoss(businessId, q);
  }

  @Get('period-lock')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: PeriodLockResponseDto })
  periodLock(
    @Param('businessId') businessId: string,
  ): Promise<PeriodLockResponseDto> {
    return this.ledger.periodLock(businessId);
  }

  @Put('period-lock')
  @BusinessRoles(...LEDGER_CLOSERS)
  @ApiOkResponse({ type: PeriodLockResponseDto })
  setPeriodLock(
    @Param('businessId') businessId: string,
    @Body() dto: SetPeriodLockDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PeriodLockResponseDto> {
    return this.ledger.setPeriodLock(businessId, dto.lockedThrough, {
      userId: session.user.id,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent: req.headers['user-agent'],
    });
  }
}
