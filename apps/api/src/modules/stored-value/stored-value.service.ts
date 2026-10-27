import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  STORED_VALUE_MAX_AMOUNT,
  VOUCHER_MAX_VALIDITY_DAYS,
  canManageVouchers,
  formatVoucherCode,
  formatVoucherNumber,
  redactFreeText,
} from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
  parseDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import { CronLock } from 'src/lib/locks';
import { TenantContext } from 'src/lib/tenant';
import {
  hashVoucherCode,
  isWholePaise,
  lockVoucher,
  lockWallet,
  moneyOf,
  moveVoucherTx,
  moveWalletTx,
  newVoucherCode,
  voucherHashOf,
  voucherNotFound,
  voucherSpendable,
  walletNotFound,
  type VoucherRow,
} from 'src/lib/stored-value';
import { CashDrawerService } from 'src/modules/cash-drawer';
import { PrismaService } from 'src/modules/prisma';
import type {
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
  WalletEntryDto,
  WalletListResponseDto,
  WalletStatementDto,
  WalletTopUpDto,
  WalletTopUpResponseDto,
} from './dto/stored-value.dto';

type Tx = Prisma.TransactionClient;

export interface StoredValueActor {
  userId: string;
  role: string | null;
  context?: { ipAddress?: string; userAgent?: string };
}

/** Vouchers closed per expiry sweep tick. */
const EXPIRY_BATCH = 200;

const money = (n: unknown) => moneyOf(n).toFixed(2);
const tzOf = (tz: string | null | undefined) =>
  tz && isValidTimeZone(tz) ? tz : 'UTC';

const VOUCHER_SELECT = {
  id: true,
  number: true,
  currency: true,
  faceValue: true,
  balance: true,
  status: true,
  expiresAt: true,
  method: true,
  issuedAt: true,
  issuedBy: true,
  replacedFromId: true,
  closedAt: true,
  closedAmount: true,
  voidSettlement: true,
} satisfies Prisma.GiftVoucherSelect;

type VoucherRead = Prisma.GiftVoucherGetPayload<{
  select: typeof VOUCHER_SELECT;
}>;

type InvalidCode = {
  code:
    'WALLET_TOP_UP_INVALID' | 'VOUCHER_ISSUE_INVALID' | 'VOUCHER_VOID_INVALID';
};

function invalid(c: InvalidCode, field: string, message: string) {
  return new UnprocessableEntityException({
    code: c.code,
    message,
    details: { field },
  });
}

function drawerClosed() {
  return new ConflictException({
    code: 'WALLET_DRAWER_CLOSED',
    message:
      'Open the cash drawer to take cash for store credit or a voucher, or take card or UPI.',
  });
}

/**
 * Store credit wallets and gift vouchers (RX-48, retail-erp-plan §6 lane T).
 * The money core (locks, balances, entries) is `src/lib/stored-value`; the
 * till's `store_credit` / `gift_voucher` tenders are spent inside the payment
 * transaction (`PaymentService`). This service does the rest: top-ups,
 * voucher sales, balance checks, voids, replacements, expiry and the lists.
 *
 * Every query is scoped by `businessId`. A top-up or a voucher sale is one
 * transaction: the wallet or voucher row lock, then (cash) the open drawer
 * session's lock, the entry, the drawer `receipt` movement, the accounting
 * outbox row and the audit row (ids and amounts only). Idempotent on its key.
 *
 * Personal data: wallets reference the per-business `Customer` by id only;
 * a list row reads the customer's name for display. Vouchers are bearer
 * instruments and record no customer. Codes are never stored, logged or
 * audited: only their salted hash.
 */
@Injectable()
export class StoredValueService {
  private readonly logger = new Logger(StoredValueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly drawers: CashDrawerService,
  ) {}

  // ── Wallets ─────────────────────────────────────────────────────────

  async walletBalance(
    businessId: string,
    customerId: string,
  ): Promise<WalletBalanceDto> {
    const { currency } = await this.businessOf(businessId);
    await this.assertCustomer(businessId, customerId);
    const w = await this.prisma.customerWallet.findFirst({
      where: { businessId, customerId },
      select: { currency: true, balance: true },
    });
    return {
      customerId,
      exists: !!w,
      currency: w?.currency ?? currency,
      balance: money(w?.balance ?? 0),
    };
  }

  async walletStatement(
    businessId: string,
    customerId: string,
    page: { limit: number; offset: number },
  ): Promise<WalletStatementDto> {
    const head = await this.walletBalance(businessId, customerId);
    if (!head.exists) return { ...head, entries: [], total: 0 };
    const where = { businessId, customerId };
    const total = await this.prisma.walletEntry.count({ where });
    const rows = await this.prisma.walletEntry.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: page.limit,
      skip: page.offset,
      select: {
        id: true,
        kind: true,
        amount: true,
        balanceAfter: true,
        method: true,
        orderId: true,
        returnId: true,
        createdAt: true,
      },
    });
    const orders = await this.orderLabels(
      businessId,
      rows.map((r) => r.orderId),
    );
    return {
      ...head,
      total,
      entries: rows.map((r) => this.walletEntryDto(r, orders)),
    };
  }

  async listWallets(
    businessId: string,
    page: { limit: number; offset: number },
  ): Promise<WalletListResponseDto> {
    const { currency } = await this.businessOf(businessId);
    const where = { businessId, balance: { gt: 0 } };
    const total = await this.prisma.customerWallet.count({ where });
    const sum = await this.prisma.customerWallet.aggregate({
      where,
      _sum: { balance: true },
    });
    const rows = await this.prisma.customerWallet.findMany({
      where,
      orderBy: [{ balance: 'desc' }, { id: 'asc' }],
      take: page.limit,
      skip: page.offset,
      select: {
        customerId: true,
        balance: true,
        updatedAt: true,
        customer: { select: { name: true } },
      },
    });
    return {
      currency,
      total,
      liability: money(sum._sum.balance ?? 0),
      wallets: rows.map((r) => ({
        customerId: r.customerId,
        customerName: r.customer?.name ?? null,
        balance: money(r.balance),
        updatedAt: r.updatedAt,
      })),
    };
  }

  async topUp(
    businessId: string,
    customerId: string,
    dto: WalletTopUpDto,
    actor: StoredValueActor,
  ): Promise<WalletTopUpResponseDto> {
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({
      walletTopUp: { customerId, ...body },
    });
    const prior = await this.topUpReplay(
      businessId,
      idempotencyKey,
      requestHash,
    );
    if (prior) return prior;
    const amount = this.assertAmount(dto.amount, {
      code: 'WALLET_TOP_UP_INVALID',
    });
    const { currency } = await this.businessOf(businessId);
    const customer = await this.assertCustomer(businessId, customerId);
    if (customer.status === 'merged') {
      throw invalid(
        { code: 'WALLET_TOP_UP_INVALID' },
        'customerId',
        'This customer was merged into another one. Top up the remaining customer.',
      );
    }
    const reference = dto.reference?.trim() || null;
    let entryId: string;
    try {
      entryId = await this.prisma.$transaction(async (tx) => {
        // Customer before wallet (the lock order a merge takes): a merge
        // committing meanwhile is seen here, never topped up behind.
        const [row] = await tx.$queryRaw<Array<{ status: string }>>`
          SELECT "status" FROM "customers"
           WHERE "business_id" = ${businessId} AND "id" = ${customerId}
             FOR SHARE`;
        if (!row) throw walletNotFound();
        if (row.status === 'merged') {
          throw invalid(
            { code: 'WALLET_TOP_UP_INVALID' },
            'customerId',
            'This customer was merged into another one. Top up the remaining customer.',
          );
        }
        const wallet = await lockWallet(tx, {
          businessId,
          customerId,
          currency,
          open: true,
        });
        if (!wallet) throw walletNotFound();
        if (wallet.currency !== currency) {
          throw new UnprocessableEntityException({
            code: 'WALLET_CURRENCY_MISMATCH',
            message: `This customer's store credit is in ${wallet.currency}.`,
            details: { walletCurrency: wallet.currency, currency },
          });
        }
        const id = randomUUID();
        const drawerSessionId =
          dto.method === 'cash'
            ? await this.lockOpenDrawer(tx, businessId)
            : null;
        await moveWalletTx(tx, {
          id,
          businessId,
          wallet,
          amount,
          kind: 'top_up',
          method: dto.method,
          reference,
          drawerSessionId,
          idempotencyKey,
          requestHash,
          createdBy: actor.userId,
        });
        if (drawerSessionId) {
          const recorded = await this.drawers.recordTransaction(
            businessId,
            {
              id: randomUUID(),
              type: 'receipt',
              amount,
              description: 'Store credit top-up',
              walletEntryId: id,
              performedBy: actor.userId,
              performedAt: new Date().toISOString(),
            },
            tx,
          );
          if (!recorded) throw drawerClosed();
        }
        await enqueueAccounting(tx, {
          businessId,
          docType: 'wallet_entry',
          docId: id,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'wallet.top_up',
            resource: 'customer',
            resourceId: customerId,
            details: {
              walletEntryId: id,
              customerId,
              method: dto.method,
              amount: amount.toFixed(2),
              ...(drawerSessionId && { drawerSessionId }),
            },
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return id;
      });
    } catch (err) {
      const raced = await this.topUpReplay(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (raced) return raced;
      throw err;
    }
    return this.topUpResponse(businessId, entryId, dto.method === 'cash');
  }

  // ── Vouchers ────────────────────────────────────────────────────────

  async issueVoucher(
    businessId: string,
    dto: IssueVoucherDto,
    actor: StoredValueActor,
  ): Promise<IssuedVoucherDto> {
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ voucherIssue: body });
    const prior = await this.issueReplay(
      businessId,
      idempotencyKey,
      requestHash,
    );
    if (prior) return prior;
    const amount = this.assertAmount(dto.amount, {
      code: 'VOUCHER_ISSUE_INVALID',
    });
    const { currency, timeZone } = await this.businessOf(businessId);
    const expiresAt = this.expiryOf(dto.expiresOn, timeZone);
    const reference = dto.reference?.trim() || null;
    const code = newVoucherCode();
    let voucherId: string;
    try {
      voucherId = await this.prisma.$transaction(async (tx) => {
        const created = await this.createVoucherTx(tx, {
          businessId,
          code,
          currency,
          faceValue: amount,
          expiresAt,
          method: dto.method,
          reference,
          replacedFromId: null,
          idempotencyKey,
          requestHash,
          issuedBy: actor.userId,
        });
        if (dto.method === 'cash') {
          const drawerSessionId = await this.lockOpenDrawer(tx, businessId);
          await tx.giftVoucher.updateMany({
            where: { id: created.id, businessId },
            data: { drawerSessionId },
          });
          const recorded = await this.drawers.recordTransaction(
            businessId,
            {
              id: randomUUID(),
              type: 'receipt',
              amount,
              description: `Gift voucher ${formatVoucherNumber(created.number)} sold`,
              giftVoucherId: created.id,
              performedBy: actor.userId,
              performedAt: new Date().toISOString(),
            },
            tx,
          );
          if (!recorded) throw drawerClosed();
        }
        await enqueueAccounting(tx, {
          businessId,
          docType: 'gift_voucher',
          docId: created.id,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'gift_voucher.issue',
            resource: 'gift_voucher',
            resourceId: created.id,
            details: {
              voucherNumber: formatVoucherNumber(created.number),
              method: dto.method,
              amount: amount.toFixed(2),
              ...(expiresAt && { expiresAt: expiresAt.toISOString() }),
            },
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return created.id;
      });
    } catch (err) {
      const raced = await this.issueReplay(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (raced) return raced;
      throw err;
    }
    const voucher = await this.readVoucher(businessId, voucherId);
    this.logger.log(`Gift voucher ${voucher.number} issued for ${businessId}`);
    return {
      voucher,
      code: formatVoucherCode(code),
      ...(dto.method === 'cash' && { drawerRecorded: true }),
    };
  }

  async checkVoucher(
    businessId: string,
    dto: CheckVoucherDto,
  ): Promise<VoucherCheckDto> {
    const codeHash = voucherHashOf(businessId, dto.code);
    const v = await this.prisma.giftVoucher.findFirst({
      where: { businessId, codeHash },
      select: VOUCHER_SELECT,
    });
    if (!v) throw voucherNotFound();
    const view = this.voucherDto(v, null);
    return {
      number: view.number,
      currency: view.currency,
      balance: view.balance,
      status: view.status,
      spendable: view.spendable,
      expiresAt: view.expiresAt,
    };
  }

  async listVouchers(
    businessId: string,
    query: VoucherListQueryDto,
    page: { limit: number; offset: number },
  ): Promise<VoucherListResponseDto> {
    const { currency } = await this.businessOf(businessId);
    const n = query.q?.trim().toUpperCase().replace(/^GV-?/, '');
    const number = n && /^\d{1,9}$/.test(n) ? Number(n) : undefined;
    if (query.q?.trim() && number === undefined) {
      return {
        vouchers: [],
        total: 0,
        currency,
        liability: '0.00',
        awaitingExpiry: '0.00',
      };
    }
    const where: Prisma.GiftVoucherWhereInput = {
      businessId,
      ...(query.status && { status: query.status }),
      ...(number !== undefined && { number }),
    };
    const total = await this.prisma.giftVoucher.count({ where });
    const rows = await this.prisma.giftVoucher.findMany({
      where,
      orderBy: [{ issuedAt: 'desc' }, { number: 'desc' }],
      take: page.limit,
      skip: page.offset,
      select: VOUCHER_SELECT,
    });
    const liability = await this.voucherLiability(businessId);
    const replaced = await this.numbersOf(
      businessId,
      rows.map((r) => r.replacedFromId),
    );
    return {
      currency,
      total,
      liability: liability.outstanding,
      awaitingExpiry: liability.awaitingExpiry,
      vouchers: rows.map((r) => this.voucherDto(r, replaced)),
    };
  }

  async voucherDetail(
    businessId: string,
    voucherId: string,
  ): Promise<VoucherDetailDto> {
    const v = await this.prisma.giftVoucher.findFirst({
      where: { id: voucherId, businessId },
      select: { ...VOUCHER_SELECT, voidReason: true },
    });
    if (!v) throw voucherNotFound();
    const entries = await this.prisma.giftVoucherEntry.findMany({
      where: { businessId, voucherId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        kind: true,
        amount: true,
        balanceAfter: true,
        orderId: true,
        createdAt: true,
      },
    });
    const orders = await this.orderLabels(
      businessId,
      entries.map((e) => e.orderId),
    );
    const replaced = await this.numbersOf(businessId, [v.replacedFromId]);
    return {
      ...this.voucherDto(v, replaced),
      voidReason: v.voidReason ?? null,
      entries: entries.map((e) => ({
        kind: e.kind,
        amount: money(e.amount),
        balanceAfter: money(e.balanceAfter),
        orderId: e.orderId,
        orderNumber: e.orderId
          ? (orders.get(e.orderId)?.invoiceNumber ??
            orders.get(e.orderId)?.orderNumber ??
            null)
          : null,
        createdAt: e.createdAt,
      })),
    };
  }

  /**
   * Cancel a voucher (MANAGER+): its balance is paid back (`cash` out of the
   * open drawer, `card`/`upi` outside the app) or forfeited (unclaimed
   * income). The voucher can't be spent again.
   */
  async voidVoucher(
    businessId: string,
    voucherId: string,
    dto: VoidVoucherDto,
    actor: StoredValueActor,
  ): Promise<VoucherDto> {
    if (!canManageVouchers(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'A manager cancels gift vouchers.',
        details: { required: 'manager' },
      });
    }
    const reason = redactFreeText(dto.reason.trim()).slice(0, 300);
    if (reason.length < 3) {
      throw invalid(
        { code: 'VOUCHER_VOID_INVALID' },
        'reason',
        'Say why it is cancelled.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const v = await lockVoucher(tx, businessId, { id: voucherId });
      if (!v) throw voucherNotFound();
      this.assertActive(v);
      const balance = moneyOf(v.balance);
      const now = new Date();
      if (balance > 0.004) {
        // The drawer after the voucher (the lock order every writer shares).
        if (dto.settlement === 'cash') {
          await this.lockOpenDrawer(tx, businessId, true);
        }
        await moveVoucherTx(tx, {
          businessId,
          voucher: v,
          amount: -balance,
          kind: 'void',
          createdBy: actor.userId,
          data: this.closeData('voided', balance, now, {
            voidedAt: now,
            voidedBy: actor.userId,
            voidReason: reason,
            voidSettlement: dto.settlement,
          }),
        });
        if (dto.settlement === 'cash') {
          const recorded = await this.drawers.recordTransaction(
            businessId,
            {
              id: randomUUID(),
              type: 'payout',
              amount: balance,
              description: `Gift voucher ${formatVoucherNumber(v.number)} cancelled, paid back`,
              giftVoucherId: v.id,
              performedBy: actor.userId,
              performedAt: now.toISOString(),
            },
            tx,
          );
          if (!recorded) {
            throw invalid(
              { code: 'VOUCHER_VOID_INVALID' },
              'settlement',
              'Open the cash drawer to pay the balance back in cash.',
            );
          }
        }
      } else {
        await tx.giftVoucher.updateMany({
          where: { id: v.id, businessId },
          data: this.closeData('voided', 0, now, {
            voidedAt: now,
            voidedBy: actor.userId,
            voidReason: reason,
            voidSettlement: dto.settlement,
          }),
        });
      }
      await enqueueAccounting(tx, {
        businessId,
        docType: 'gift_voucher',
        docId: v.id,
        version: 2,
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'gift_voucher.void',
          resource: 'gift_voucher',
          resourceId: v.id,
          details: {
            voucherNumber: formatVoucherNumber(v.number),
            settlement: dto.settlement,
            amount: balance.toFixed(2),
          },
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
    return this.readVoucher(businessId, voucherId);
  }

  /**
   * A lost or never-printed code: a new voucher carries the balance and the
   * expiry under a new code (shown once); the old code stops working.
   * MANAGER+ only (a cashier replacing a voucher they just handed over
   * would kill the customer's printed code), audited.
   */
  async replaceVoucher(
    businessId: string,
    voucherId: string,
    dto: ReplaceVoucherDto,
    actor: StoredValueActor,
  ): Promise<IssuedVoucherDto> {
    if (!canManageVouchers(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'A manager replaces gift vouchers.',
        details: { required: 'manager' },
      });
    }
    const reason = redactFreeText(dto.reason.trim()).slice(0, 300);
    if (reason.length < 3) {
      throw invalid(
        { code: 'VOUCHER_VOID_INVALID' },
        'reason',
        'Say why it is replaced.',
      );
    }
    const code = newVoucherCode();
    const newId = await this.prisma.$transaction(async (tx) => {
      const v = await lockVoucher(tx, businessId, { id: voucherId });
      if (!v) throw voucherNotFound();
      this.assertActive(v);
      const balance = moneyOf(v.balance);
      if (balance <= 0.004) {
        throw new ConflictException({
          code: 'VOUCHER_INSUFFICIENT',
          message: 'Nothing is left on this voucher to move to a new code.',
          details: { balance: 0, requested: 0 },
        });
      }
      const now = new Date();
      await moveVoucherTx(tx, {
        businessId,
        voucher: v,
        amount: -balance,
        kind: 'replace_out',
        createdBy: actor.userId,
        data: this.closeData('replaced', balance, now, {
          voidReason: reason,
        }),
      });
      const created = await this.createVoucherTx(tx, {
        businessId,
        code,
        currency: v.currency,
        faceValue: balance,
        expiresAt: v.expires_at,
        method: null,
        reference: null,
        replacedFromId: v.id,
        idempotencyKey: null,
        requestHash: null,
        issuedBy: actor.userId,
        entryKind: 'replace_in',
      });
      await enqueueAccounting(tx, {
        businessId,
        docType: 'gift_voucher',
        docId: v.id,
        version: 2,
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'gift_voucher.replace',
          resource: 'gift_voucher',
          resourceId: v.id,
          details: {
            voucherNumber: formatVoucherNumber(v.number),
            newVoucherId: created.id,
            newVoucherNumber: formatVoucherNumber(created.number),
            amount: balance.toFixed(2),
          },
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return created.id;
    });
    return {
      voucher: await this.readVoucher(businessId, newId),
      code: formatVoucherCode(code),
    };
  }

  async summary(businessId: string): Promise<StoredValueSummaryDto> {
    const { currency } = await this.businessOf(businessId);
    const wallets = await this.prisma.customerWallet.aggregate({
      where: { businessId, balance: { gt: 0 } },
      _sum: { balance: true },
      _count: { _all: true },
    });
    const vouchers = await this.prisma.giftVoucher.aggregate({
      where: { businessId, status: 'active', balance: { gt: 0 } },
      _sum: { balance: true },
      _count: { _all: true },
    });
    const w = moneyOf(wallets._sum.balance ?? 0);
    const v = moneyOf(vouchers._sum.balance ?? 0);
    return {
      currency,
      walletLiability: w.toFixed(2),
      walletsWithBalance: wallets._count._all,
      voucherLiability: v.toFixed(2),
      vouchersOutstanding: vouchers._count._all,
      totalLiability: (w + v).toFixed(2),
    };
  }

  // ── Expiry ──────────────────────────────────────────────────────────

  /**
   * Close every active voucher whose expiry has passed (hourly, one
   * instance under `@CronLock`): its balance becomes unclaimed income (no
   * GST: there was no supply; Circular 243/37/2024-GST). Each voucher in its
   * own short transaction under its row lock, dated its expiry.
   */
  @Cron('0 7 * * * *')
  @CronLock('stored-value:expiry', { ttlMs: 10 * 60_000 })
  async expireDue(now: Date = new Date()): Promise<number> {
    let closed = 0;
    let due: Array<{ id: string; businessId: string }>;
    try {
      // Every business's due vouchers (the documented cross-tenant read);
      // each is then closed in its own business's scope.
      due = await TenantContext.runCrossTenant(() =>
        this.prisma.giftVoucher.findMany({
          where: { status: 'active', expiresAt: { lte: now } },
          orderBy: { expiresAt: 'asc' },
          take: EXPIRY_BATCH,
          select: { id: true, businessId: true },
        }),
      );
    } catch (err) {
      // Not migrated yet, or the database is away: try again next hour.
      this.logger.debug(`voucher expiry skipped: ${String(err).slice(0, 200)}`);
      return 0;
    }
    for (const d of due) {
      try {
        const done = await TenantContext.run({ businessId: d.businessId }, () =>
          this.expireOne(d.businessId, d.id, now),
        );
        if (done) closed += 1;
      } catch (err) {
        // One voucher that fails never holds up the others.
        this.logger.warn(
          `voucher expiry failed for ${d.businessId}/${d.id}: ${String(err).slice(0, 200)}`,
        );
      }
    }
    if (closed) this.logger.log(`gift vouchers expired: ${closed}`);
    return closed;
  }

  /** Close one expired voucher (false when it is no longer due). */
  async expireOne(
    businessId: string,
    voucherId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const v = await lockVoucher(tx, businessId, { id: voucherId });
      if (!v || v.status !== 'active' || !v.expires_at) return false;
      if (v.expires_at.getTime() > now.getTime()) return false;
      const balance = moneyOf(v.balance);
      if (balance > 0.004) {
        await moveVoucherTx(tx, {
          businessId,
          voucher: v,
          amount: -balance,
          kind: 'expire',
          data: this.closeData('expired', balance, v.expires_at),
        });
      } else {
        await tx.giftVoucher.updateMany({
          where: { id: v.id, businessId },
          data: this.closeData('expired', 0, v.expires_at),
        });
      }
      await enqueueAccounting(tx, {
        businessId,
        docType: 'gift_voucher',
        docId: v.id,
        version: 2,
      });
      return true;
    });
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  private closeData(
    status: 'voided' | 'expired' | 'replaced',
    amount: number,
    at: Date,
    extra: Prisma.GiftVoucherUpdateManyMutationInput = {},
  ): Prisma.GiftVoucherUpdateManyMutationInput {
    return {
      status,
      closedAmount: amount.toFixed(2),
      closedAt: at,
      ...(amount <= 0.004 && { balance: '0.00' }),
      ...extra,
    };
  }

  private assertActive(v: VoucherRow): void {
    if (v.status !== 'active') {
      throw new ConflictException({
        code: 'VOUCHER_NOT_ACTIVE',
        message:
          v.status === 'expired'
            ? 'This voucher has expired.'
            : 'This voucher is already closed.',
        details: { status: v.status },
      });
    }
  }

  private async createVoucherTx(
    tx: Tx,
    p: {
      businessId: string;
      code: string;
      currency: string;
      faceValue: number;
      expiresAt: Date | null;
      method: string | null;
      reference: string | null;
      replacedFromId: string | null;
      idempotencyKey: string | null;
      requestHash: string | null;
      issuedBy: string;
      entryKind?: 'issue' | 'replace_in';
    },
  ): Promise<{ id: string; number: number }> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`gvoucher:${p.businessId}`}))`;
    const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
      SELECT coalesce(max("number"), 0)::int + 1 AS next
        FROM "gift_vouchers" WHERE "business_id" = ${p.businessId}`;
    const number = Number(next);
    const id = randomUUID();
    await tx.giftVoucher.create({
      select: { id: true },
      data: {
        id,
        businessId: p.businessId,
        number,
        codeHash: hashVoucherCode(p.businessId, p.code),
        currency: p.currency,
        faceValue: p.faceValue.toFixed(2),
        balance: p.faceValue.toFixed(2),
        expiresAt: p.expiresAt,
        method: p.method,
        reference: p.reference,
        replacedFromId: p.replacedFromId,
        idempotencyKey: p.idempotencyKey,
        requestHash: p.requestHash,
        issuedBy: p.issuedBy,
      },
    });
    // Its first entry (the row already holds the balance).
    await moveVoucherTx(tx, {
      businessId: p.businessId,
      voucher: {
        id,
        number,
        currency: p.currency,
        face_value: p.faceValue,
        balance: 0,
        status: 'active',
        expires_at: p.expiresAt,
      },
      amount: p.faceValue,
      kind: p.entryKind ?? 'issue',
      createdBy: p.issuedBy,
      entryOnly: true,
    });
    return { id, number };
  }

  private assertAmount(amount: number, code: InvalidCode): number {
    if (
      !isWholePaise(amount) ||
      amount < 1 ||
      amount > STORED_VALUE_MAX_AMOUNT
    ) {
      throw invalid(
        code,
        'amount',
        `Enter an amount from 1 to ${STORED_VALUE_MAX_AMOUNT.toLocaleString('en-IN')}.`,
      );
    }
    return Math.round(amount * 100) / 100;
  }

  /** `expiresOn` (business date, inclusive) → the instant it stops working. */
  private expiryOf(
    expiresOn: string | undefined,
    timeZone: string,
  ): Date | null {
    if (!expiresOn) return null;
    const day = new Date(`${expiresOn}T00:00:00.000Z`);
    if (
      Number.isNaN(day.getTime()) ||
      day.toISOString().slice(0, 10) !== expiresOn
    ) {
      throw invalid(
        { code: 'VOUCHER_ISSUE_INVALID' },
        'expiresOn',
        'Use a real date like 2027-03-31.',
      );
    }
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const max = new Date(`${today}T00:00:00.000Z`);
    max.setUTCDate(max.getUTCDate() + VOUCHER_MAX_VALIDITY_DAYS);
    if (expiresOn < today || day.getTime() > max.getTime()) {
      throw invalid(
        { code: 'VOUCHER_ISSUE_INVALID' },
        'expiresOn',
        'Pick an expiry from today to five years ahead.',
      );
    }
    const next = new Date(day);
    next.setUTCDate(next.getUTCDate() + 1);
    return parseDateOnlyInTz(next.toISOString().slice(0, 10), timeZone);
  }

  private async lockOpenDrawer(
    tx: Tx,
    businessId: string,
    forVoid = false,
  ): Promise<string> {
    const [row] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "cash_drawer_sessions"
       WHERE "business_id" = ${businessId} AND "status" = 'open'
       ORDER BY "opened_at" DESC LIMIT 1 FOR UPDATE`;
    if (!row) {
      if (forVoid) {
        throw invalid(
          { code: 'VOUCHER_VOID_INVALID' },
          'settlement',
          'Open the cash drawer to pay the balance back in cash.',
        );
      }
      throw drawerClosed();
    }
    return row.id;
  }

  private async businessOf(
    businessId: string,
  ): Promise<{ currency: string; timeZone: string }> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { currency: true, timezone: true },
    });
    if (!b) throw new NotFoundException('Business not found');
    return { currency: b.currency || 'INR', timeZone: tzOf(b.timezone) };
  }

  private async assertCustomer(
    businessId: string,
    customerId: string,
  ): Promise<{ id: string; status: string }> {
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
      select: { id: true, status: true },
    });
    if (!c) throw walletNotFound();
    return c;
  }

  private async orderLabels(
    businessId: string,
    ids: Array<string | null>,
  ): Promise<
    Map<string, { orderNumber: string; invoiceNumber: string | null }>
  > {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const rows = await this.prisma.order.findMany({
      where: { businessId, id: { in: unique } },
      select: { id: true, orderNumber: true, invoiceNumber: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async numbersOf(
    businessId: string,
    ids: Array<string | null>,
  ): Promise<Map<string, number>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const rows = await this.prisma.giftVoucher.findMany({
      where: { businessId, id: { in: unique } },
      select: { id: true, number: true },
    });
    return new Map(rows.map((r) => [r.id, r.number]));
  }

  private async voucherLiability(
    businessId: string,
  ): Promise<{ outstanding: string; awaitingExpiry: string }> {
    const now = new Date();
    const live = await this.prisma.giftVoucher.aggregate({
      where: {
        businessId,
        status: 'active',
        balance: { gt: 0 },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      _sum: { balance: true },
    });
    const due = await this.prisma.giftVoucher.aggregate({
      where: {
        businessId,
        status: 'active',
        balance: { gt: 0 },
        expiresAt: { lte: now },
      },
      _sum: { balance: true },
    });
    return {
      outstanding: money(live._sum.balance ?? 0),
      awaitingExpiry: money(due._sum.balance ?? 0),
    };
  }

  private async readVoucher(
    businessId: string,
    voucherId: string,
  ): Promise<VoucherDto> {
    const v = await this.prisma.giftVoucher.findFirst({
      where: { id: voucherId, businessId },
      select: VOUCHER_SELECT,
    });
    if (!v) throw voucherNotFound();
    return this.voucherDto(
      v,
      await this.numbersOf(businessId, [v.replacedFromId]),
    );
  }

  private voucherDto(
    v: VoucherRead,
    replaced: Map<string, number> | null,
  ): VoucherDto {
    const now = new Date();
    const spendable = voucherSpendable(
      { status: v.status, balance: v.balance, expires_at: v.expiresAt },
      now,
    );
    const expired =
      v.status === 'active' &&
      !!v.expiresAt &&
      v.expiresAt.getTime() <= now.getTime();
    const status =
      v.status !== 'active'
        ? v.status
        : expired
          ? 'expired'
          : moneyOf(v.balance) <= 0.004
            ? 'used'
            : 'active';
    const replacedNumber = v.replacedFromId
      ? replaced?.get(v.replacedFromId)
      : undefined;
    return {
      id: v.id,
      number: formatVoucherNumber(v.number),
      currency: v.currency,
      faceValue: money(v.faceValue),
      balance: money(v.balance),
      status,
      spendable,
      expiresAt: v.expiresAt,
      method: v.method,
      issuedAt: v.issuedAt,
      replacedFromNumber:
        replacedNumber !== undefined
          ? formatVoucherNumber(replacedNumber)
          : null,
      closedAt: v.closedAt,
      closedAmount: v.closedAmount === null ? null : money(v.closedAmount),
      voidSettlement: v.voidSettlement,
    };
  }

  private walletEntryDto(
    r: {
      id: string;
      kind: string;
      amount: unknown;
      balanceAfter: unknown;
      method: string | null;
      orderId: string | null;
      returnId: string | null;
      createdAt: Date;
    },
    orders: Map<string, { orderNumber: string; invoiceNumber: string | null }>,
  ): WalletEntryDto {
    const o = r.orderId ? orders.get(r.orderId) : undefined;
    return {
      id: r.id,
      kind: r.kind,
      amount: money(r.amount),
      balanceAfter: money(r.balanceAfter),
      method: r.method,
      orderId: r.orderId,
      orderNumber: o?.orderNumber ?? null,
      invoiceNumber: o?.invoiceNumber ?? null,
      returnId: r.returnId,
      createdAt: r.createdAt,
    };
  }

  private async topUpReplay(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<WalletTopUpResponseDto | null> {
    const prior = await this.prisma.walletEntry.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true, method: true },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) throw keyReused();
    return {
      ...(await this.topUpResponse(
        businessId,
        prior.id,
        prior.method === 'cash',
      )),
      idempotentReplay: true,
    };
  }

  private async topUpResponse(
    businessId: string,
    entryId: string,
    cash: boolean,
  ): Promise<WalletTopUpResponseDto> {
    const e = await this.prisma.walletEntry.findFirst({
      where: { id: entryId, businessId },
      select: {
        id: true,
        kind: true,
        amount: true,
        balanceAfter: true,
        method: true,
        orderId: true,
        returnId: true,
        createdAt: true,
        customerId: true,
      },
    });
    if (!e) throw walletNotFound();
    return {
      wallet: await this.walletBalance(businessId, e.customerId),
      entry: this.walletEntryDto(e, new Map()),
      ...(cash && { drawerRecorded: true }),
    };
  }

  private async issueReplay(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<IssuedVoucherDto | null> {
    const prior = await this.prisma.giftVoucher.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) throw keyReused();
    // The code can't be shown again (only its hash is kept). A manager can
    // replace it for a new code.
    return {
      voucher: await this.readVoucher(businessId, prior.id),
      idempotentReplay: true,
    };
  }
}

function keyReused() {
  return new ConflictException({
    code: 'IDEMPOTENCY_KEY_REUSED',
    message: 'This request key was already used for a different request.',
  });
}
