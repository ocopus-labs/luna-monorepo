import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  AllowClosingBusiness,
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
  LedgerDayBookFilterDto,
  LedgerDayBookQueryDto,
  LedgerDayBookResponseDto,
  LedgerOverviewResponseDto,
  ProfitAndLossQueryDto,
  LedgerStatementQueryDto,
  LedgerStatementResponseDto,
  PeriodLockHistoryResponseDto,
  PeriodLockResponseDto,
  ProfitAndLossResponseDto,
  SetPeriodLockDto,
  TrialBalanceResponseDto,
} from './dto/ledger.dto';
import {
  BalanceSheetQueryDto,
  BalanceSheetResponseDto,
  ClosePeriodDto,
  LedgerOpeningResponseDto,
  PeriodCloseChecklistDto,
  PeriodCloseListResponseDto,
  PeriodCloseQueryDto,
  PostLedgerOpeningDto,
  ReopenPeriodDto,
  SaveLedgerOpeningDto,
} from './dto/books-rx45.dto';
import { LedgerService } from './ledger.service';
import { BalanceSheetService } from './balance-sheet.service';
import { LedgerOpeningService } from './ledger-opening.service';
import { PeriodCloseService, monthEnd } from './period-close.service';
import {
  balanceSheetCsv,
  dayBookCsv,
  profitAndLossCsv,
  statementCsv,
  trialBalanceCsv,
} from './ledger-csv';
import type { FinanceExportKind } from 'src/lib/common/utils/export-audit.util';

const CSV_DOC = {
  description: 'The report as CSV (one currency).',
  content: { 'text/csv': { schema: { type: 'string' } } },
} as const;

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
 * RX-45: the owner side only: posting the opening balances and reopening a
 * closed month (a manager or the accountant can't undo a close).
 */
export const LEDGER_OWNERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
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
  constructor(
    private readonly ledger: LedgerService,
    private readonly balanceSheets: BalanceSheetService,
    private readonly openings: LedgerOpeningService,
    private readonly closes: PeriodCloseService,
  ) {}

  // ── RX-45: balance sheet ─────────────────────────────────────────────

  @Get('balance-sheet')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: BalanceSheetResponseDto })
  balanceSheet(
    @Param('businessId') businessId: string,
    @Query() q: BalanceSheetQueryDto,
  ): Promise<BalanceSheetResponseDto> {
    return this.balanceSheets.balanceSheet(businessId, q);
  }

  @Get('balance-sheet/export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_DOC)
  @BusinessRoles(...LEDGER_READERS)
  async balanceSheetExport(
    @Param('businessId') businessId: string,
    @Query() q: BalanceSheetQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const bs = await this.balanceSheets.balanceSheet(businessId, q);
    await this.audit(
      req,
      session,
      businessId,
      'ledger_balance_sheet',
      {
        to: bs.asOf,
        filters: {
          currency: bs.currency,
          ...(bs.compareAsOf ? { compareAsOf: bs.compareAsOf } : {}),
        },
      },
      bs.sections.reduce(
        (n, s) => n + s.groups.reduce((m, g) => m + g.lines.length, 0),
        0,
      ),
    );
    return this.send(
      res,
      `balance-sheet-${bs.currency}-${bs.asOf}`,
      balanceSheetCsv(bs),
    );
  }

  // ── RX-45: opening balances ──────────────────────────────────────────

  @Get('opening')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: LedgerOpeningResponseDto })
  opening(
    @Param('businessId') businessId: string,
  ): Promise<LedgerOpeningResponseDto> {
    return this.openings.get(businessId);
  }

  /** Save a draft (MANAGER+ and the accountant); refused once posted. */
  @Put('opening')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: LedgerOpeningResponseDto })
  saveOpening(
    @Param('businessId') businessId: string,
    @Body() dto: SaveLedgerOpeningDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<LedgerOpeningResponseDto> {
    return this.openings.saveDraft(businessId, dto, this.actor(session, req));
  }

  /** Post (or re-post) as one journal entry: the owner only. */
  @Post('opening/post')
  @BusinessRoles(...LEDGER_OWNERS)
  @ApiOkResponse({ type: LedgerOpeningResponseDto })
  postOpening(
    @Param('businessId') businessId: string,
    @Body() dto: PostLedgerOpeningDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<LedgerOpeningResponseDto> {
    return this.openings.post(businessId, dto, this.actor(session, req));
  }

  // ── RX-45: month close (hard lock) ───────────────────────────────────

  /** The month-end checklist for a month (default: the next one to close). */
  @Get('period-close')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: PeriodCloseChecklistDto })
  periodCloseChecklist(
    @Param('businessId') businessId: string,
    @Query() q: PeriodCloseQueryDto,
  ): Promise<PeriodCloseChecklistDto> {
    return this.closes.checklist(businessId, q.month);
  }

  @Get('period-close/history')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: PeriodCloseListResponseDto })
  periodCloses(
    @Param('businessId') businessId: string,
  ): Promise<PeriodCloseListResponseDto> {
    return this.closes.list(businessId);
  }

  @Post('period-close')
  @BusinessRoles(...LEDGER_CLOSERS)
  @ApiOkResponse({ type: PeriodCloseChecklistDto })
  closePeriod(
    @Param('businessId') businessId: string,
    @Body() dto: ClosePeriodDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PeriodCloseChecklistDto> {
    return this.closes.close(businessId, dto, this.actor(session, req));
  }

  /** Reopen a closed month (and the later ones): the owner, with a reason. */
  @Post('period-close/reopen')
  @BusinessRoles(...LEDGER_OWNERS)
  @ApiOkResponse({ type: PeriodCloseListResponseDto })
  reopenPeriod(
    @Param('businessId') businessId: string,
    @Body() dto: ReopenPeriodDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PeriodCloseListResponseDto> {
    return this.closes.reopen(businessId, dto, this.actor(session, req));
  }

  /** What the books hold: currencies with entries, today, the period lock (RX-30). */
  @Get('overview')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: LedgerOverviewResponseDto })
  overview(
    @Param('businessId') businessId: string,
  ): Promise<LedgerOverviewResponseDto> {
    return this.ledger.overview(businessId);
  }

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

  /** The day book as CSV, one line per journal line (RX-30; audited). */
  @Get('day-book/export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_DOC)
  @BusinessRoles(...LEDGER_READERS)
  async dayBookExport(
    @Param('businessId') businessId: string,
    @Query() q: LedgerDayBookFilterDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const { currency, lines } = await this.ledger.dayBookExport(businessId, q);
    await this.audit(
      req,
      session,
      businessId,
      'ledger_day_book',
      {
        ...q,
        filters: {
          currency,
          ...(q.sourceType ? { sourceType: q.sourceType } : {}),
        },
      },
      lines.length,
    );
    return this.send(
      res,
      `day-book-${currency}-${q.from}_to_${q.to}`,
      dayBookCsv(currency, lines),
    );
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

  /** A ledger statement as CSV with opening and closing balance (RX-30; audited). */
  @Get('accounts/:accountId/statement/export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_DOC)
  @BusinessRoles(...LEDGER_READERS)
  async statementExport(
    @Param('businessId') businessId: string,
    @Param('accountId') accountId: string,
    @Query() q: LedgerStatementQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const st = await this.ledger.statementExport(businessId, accountId, q);
    await this.audit(
      req,
      session,
      businessId,
      'ledger_statement',
      {
        ...q,
        filters: {
          currency: st.currency,
          account: st.account.code,
          ...(q.partyType
            ? {
                party: q.partyId
                  ? q.partyType
                  : q.partyType === 'customer'
                    ? 'walk_in'
                    : `${q.partyType}_unassigned`,
              }
            : {}),
        },
      },
      st.lines.length,
    );
    return this.send(
      res,
      `ledger-${st.account.code}-${st.currency}-${q.from}_to_${q.to}`,
      statementCsv(st),
    );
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

  @Get('trial-balance/export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_DOC)
  @BusinessRoles(...LEDGER_READERS)
  async trialBalanceExport(
    @Param('businessId') businessId: string,
    @Query() q: LedgerAsOfQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const tb = await this.ledger.trialBalance(businessId, q);
    await this.audit(
      req,
      session,
      businessId,
      'ledger_trial_balance',
      { to: tb.asOf, filters: { currency: tb.currency } },
      tb.rows.length,
    );
    return this.send(
      res,
      `trial-balance-${tb.currency}-${tb.asOf}`,
      trialBalanceCsv(tb),
    );
  }

  @Get('profit-and-loss')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: ProfitAndLossResponseDto })
  profitAndLoss(
    @Param('businessId') businessId: string,
    @Query() q: ProfitAndLossQueryDto,
  ): Promise<ProfitAndLossResponseDto> {
    return this.ledger.profitAndLoss(businessId, q);
  }

  @Get('profit-and-loss/export')
  @AllowClosingBusiness()
  @ApiProduces('text/csv')
  @ApiOkResponse(CSV_DOC)
  @BusinessRoles(...LEDGER_READERS)
  async profitAndLossExport(
    @Param('businessId') businessId: string,
    @Query() q: ProfitAndLossQueryDto,
    @Session() session: UserSession,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const pl = await this.ledger.profitAndLoss(businessId, q);
    await this.audit(
      req,
      session,
      businessId,
      'ledger_profit_and_loss',
      {
        ...q,
        filters: {
          currency: pl.currency,
          ...(q.compare ? { compare: q.compare } : {}),
        },
      },
      pl.income.length + pl.expenses.length,
    );
    return this.send(
      res,
      `profit-and-loss-${pl.currency}-${q.from}_to_${q.to}`,
      profitAndLossCsv(pl),
    );
  }

  /** Every change of the period lock, newest first (from the audit log). */
  @Get('period-lock/history')
  @BusinessRoles(...LEDGER_READERS)
  @ApiOkResponse({ type: PeriodLockHistoryResponseDto })
  periodLockHistory(
    @Param('businessId') businessId: string,
  ): Promise<PeriodLockHistoryResponseDto> {
    return this.ledger.periodLockHistory(businessId);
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
  async setPeriodLock(
    @Param('businessId') businessId: string,
    @Body() dto: SetPeriodLockDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ): Promise<PeriodLockResponseDto> {
    // RX-45: the lock is hard now, so it only moves through a month close
    // (the checklist, the close row, the close lock): a month end closes
    // that month; any other day is refused.
    const day = dto.lockedThrough;
    const month = day.slice(0, 7);
    if (monthEnd(month) !== day) {
      throw new BadRequestException({
        code: 'PERIOD_CLOSE_INVALID',
        message: 'The books close a whole month: pick a month end.',
        details: { month, lockedThrough: day, reason: 'not_month_end' },
      });
    }
    await this.closes.close(businessId, { month }, this.actor(session, req));
    return this.ledger.periodLock(businessId);
  }

  private actor(session: UserSession, req: Request) {
    const membership = (req as Request & { businessUser?: { role?: string } })
      .businessUser;
    return {
      userId: session.user.id,
      role: membership?.role ?? null,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent: req.headers['user-agent'],
    };
  }

  private audit(
    req: Request,
    session: UserSession,
    businessId: string,
    kind: FinanceExportKind,
    range: { from?: string; to?: string; filters?: Record<string, string> },
    rows: number,
  ): Promise<void> {
    return this.ledger.recordExport({
      businessId,
      userId: session.user.id,
      kind,
      from: range.from ?? null,
      to: range.to ?? null,
      format: 'csv',
      rows,
      filters: range.filters,
      ipAddress: resolveClientIp(req) ?? undefined,
      userAgent: req.headers['user-agent'],
    });
  }

  private send(res: Response, name: string, csv: string) {
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}.csv"`,
      'Cache-Control': 'no-store',
    });
    return res.send(csv);
  }
}
