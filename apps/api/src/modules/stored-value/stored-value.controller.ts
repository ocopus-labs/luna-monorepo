import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import {
  ActorThrottle,
  BusinessRoles,
  clampPagination,
  Sanitize,
  UserSession,
} from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  StoredValueService,
  type StoredValueActor,
} from './stored-value.service';
import {
  CheckVoucherDto,
  IssueVoucherDto,
  IssuedVoucherDto,
  ReplaceVoucherDto,
  StoredValueSummaryDto,
  VoidVoucherDto,
  VoucherCheckDto,
  VoucherDetailDto,
  VoucherDto,
  VoucherListQueryDto,
  VoucherListResponseDto,
  WalletBalanceDto,
  WalletListQueryDto,
  WalletListResponseDto,
  WalletStatementDto,
  WalletStatementQueryDto,
  WalletTopUpDto,
  WalletTopUpResponseDto,
} from './dto/stored-value.dto';

/**
 * Voucher balance checks per signed-in user and business: a cashier checks a
 * voucher or two per bill. With 70-bit codes guessing is hopeless anyway;
 * this keeps anyone from trying.
 */
const VOUCHER_CHECK_THROTTLE = {
  scope: 'stored-value-voucher-check',
  limits: {
    minute: { ttl: 60_000, limit: 20 },
    hour: { ttl: 3_600_000, limit: 200 },
  },
};

/** Spelled out: the capability generator reads these statically. */
const MANAGERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

interface ReqLike {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  businessUser?: { role?: string | null };
}

const actorOf = (session: UserSession, req: ReqLike): StoredValueActor => ({
  userId: session.user.id,
  role: req?.businessUser?.role ?? null,
  context: {
    ipAddress: req?.ip,
    userAgent: req?.headers?.['user-agent'] as string | undefined,
  },
});

/**
 * Store credit wallets and gift vouchers (RX-48, retail-erp-plan §6 lane T).
 *
 * The till (STAFF too): a customer's wallet balance, a top-up, selling a
 * voucher (its code comes back once), a voucher's balance by code. The
 * office (MANAGER+ and ACCOUNTANT): lists, statements and the liability
 * totals. Voiding a voucher is MANAGER+; replacing one (a lost code) is
 * MANAGER+ too. Not gated on a feature: nothing
 * happens until someone tops up a wallet or sells a voucher. Online only
 * (the offline transport refuses writes; `wallet.topUp` / `voucher.issue`
 * are offline-refused command kinds).
 */
@Controller('business/:businessId/stored-value')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
@Sanitize()
@BusinessRoles(...MANAGERS, USER_ROLES.ACCOUNTANT)
export class StoredValueController {
  constructor(private readonly storedValue: StoredValueService) {}

  @Get('summary')
  @ApiOkResponse({ type: StoredValueSummaryDto })
  async summary(
    @Param('businessId') businessId: string,
  ): Promise<StoredValueSummaryDto> {
    return this.storedValue.summary(businessId);
  }

  // ── Wallets ─────────────────────────────────────────────────────────

  @Get('wallets')
  @ApiOkResponse({ type: WalletListResponseDto })
  async listWallets(
    @Param('businessId') businessId: string,
    @Query() query: WalletListQueryDto,
  ): Promise<WalletListResponseDto> {
    return this.storedValue.listWallets(
      businessId,
      clampPagination(query.limit, query.offset),
    );
  }

  /** The till's view: one customer's balance (STAFF too; no statement). */
  @Get('wallets/:customerId')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT)
  @ApiOkResponse({ type: WalletBalanceDto })
  async wallet(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ): Promise<WalletBalanceDto> {
    return this.storedValue.walletBalance(businessId, customerId);
  }

  @Get('wallets/:customerId/statement')
  @ApiOkResponse({ type: WalletStatementDto })
  async statement(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: WalletStatementQueryDto,
  ): Promise<WalletStatementDto> {
    return this.storedValue.walletStatement(
      businessId,
      customerId,
      clampPagination(query.limit, query.offset),
    );
  }

  /** Money in at the counter (they run the till): cash into the open drawer. */
  @Post('wallets/:customerId/top-ups')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  @ApiCreatedResponse({ type: WalletTopUpResponseDto })
  async topUp(
    @Param('businessId') businessId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: WalletTopUpDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<WalletTopUpResponseDto> {
    return this.storedValue.topUp(
      businessId,
      customerId,
      dto,
      actorOf(session, req),
    );
  }

  // ── Vouchers ────────────────────────────────────────────────────────

  @Get('vouchers')
  @ApiOkResponse({ type: VoucherListResponseDto })
  async listVouchers(
    @Param('businessId') businessId: string,
    @Query() query: VoucherListQueryDto,
  ): Promise<VoucherListResponseDto> {
    return this.storedValue.listVouchers(
      businessId,
      query,
      clampPagination(query.limit, query.offset),
    );
  }

  /** Sell a voucher (the till runs it): the code is in this response only. */
  @Post('vouchers')
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF)
  @ApiCreatedResponse({ type: IssuedVoucherDto })
  async issueVoucher(
    @Param('businessId') businessId: string,
    @Body() dto: IssueVoucherDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<IssuedVoucherDto> {
    return this.storedValue.issueVoucher(
      businessId,
      dto,
      actorOf(session, req),
    );
  }

  /** A voucher's balance by its code (the till, before taking it). */
  @Post('vouchers/check')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS, USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT)
  @ActorThrottle(VOUCHER_CHECK_THROTTLE)
  @ApiOkResponse({ type: VoucherCheckDto })
  async checkVoucher(
    @Param('businessId') businessId: string,
    @Body() dto: CheckVoucherDto,
  ): Promise<VoucherCheckDto> {
    return this.storedValue.checkVoucher(businessId, dto);
  }

  @Get('vouchers/:voucherId')
  @ApiOkResponse({ type: VoucherDetailDto })
  async voucher(
    @Param('businessId') businessId: string,
    @Param('voucherId', ParseUUIDPipe) voucherId: string,
  ): Promise<VoucherDetailDto> {
    return this.storedValue.voucherDetail(businessId, voucherId);
  }

  @Post('vouchers/:voucherId/void')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(...MANAGERS)
  @ApiOkResponse({ type: VoucherDto })
  async voidVoucher(
    @Param('businessId') businessId: string,
    @Param('voucherId', ParseUUIDPipe) voucherId: string,
    @Body() dto: VoidVoucherDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<VoucherDto> {
    return this.storedValue.voidVoucher(
      businessId,
      voucherId,
      dto,
      actorOf(session, req),
    );
  }

  /** A new code for a lost one (MANAGER+; the old code stops working). */
  @Post('vouchers/:voucherId/replace')
  @BusinessRoles(...MANAGERS)
  @ApiCreatedResponse({ type: IssuedVoucherDto })
  async replaceVoucher(
    @Param('businessId') businessId: string,
    @Param('voucherId', ParseUUIDPipe) voucherId: string,
    @Body() dto: ReplaceVoucherDto,
    @Session() session: UserSession,
    @Req() req: ReqLike,
  ): Promise<IssuedVoucherDto> {
    return this.storedValue.replaceVoucher(
      businessId,
      voucherId,
      dto,
      actorOf(session, req),
    );
  }
}
