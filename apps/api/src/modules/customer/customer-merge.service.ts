import { moveDuesReminders } from 'src/lib/receivables/dues-privacy';
import { moveEstimates } from 'src/lib/estimates/estimate-privacy';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { touchAccounting } from 'src/lib/accounting';
import {
  lockWallet,
  moneyOf,
  moveWalletTx,
  type WalletRow,
} from 'src/lib/stored-value';
import {
  CUSTOMER_MERGE_FIELDS,
  maskPhoneLast4,
  type ConsentState,
  type CustomerMergeField,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  buildEncryptedCustomerPii,
  decryptCustomerPii,
  eraseCustomerPii,
} from 'src/lib/crypto';
import { MergeCustomersDto, MergeFieldChoicesDto } from './dto';
import {
  CustomerConsentService,
  mergedConsentState,
} from './customer-consent.service';
import { loadCustomerAggregates, type CustomerViewer } from './customer-view';

type Tx = Prisma.TransactionClient;
type Side = 'survivor' | 'duplicate';

/** Order statuses a duplicate may still have and be merged. */
const SETTLED_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

/** Ledger keys a merge writes (customers-brief §6.5). */
export const mergeKeys = {
  out: (mergeId: string) => `merge:${mergeId}:out`,
  in: (mergeId: string, n: number) => `merge:${mergeId}:in:${n}`,
};

/** The default side per field: the survivor's value unless it is empty. */
function pickSide(
  field: CustomerMergeField,
  choices: MergeFieldChoicesDto | undefined,
  survivor: Record<string, unknown>,
  duplicate: Record<string, unknown>,
): Side {
  const explicit = choices?.[field];
  if (explicit) return explicit;
  const empty = (v: unknown) =>
    v == null ||
    v === '' ||
    (typeof v === 'object' && Object.keys(v).length === 0);
  return empty(survivor[field]) && !empty(duplicate[field])
    ? 'duplicate'
    : 'survivor';
}

/**
 * Customer merge (customers-brief §5.2, BE-CUS-17, D16): manager-only,
 * previewed, irreversible, in one transaction with both rows locked.
 */
@Injectable()
export class CustomerMergeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: CustomerConsentService,
  ) {}

  /** RX-48: move the duplicate's store credit balance onto the survivor. */
  private async mergeWalletsTx(
    tx: Tx,
    businessId: string,
    fromCustomerId: string,
    toCustomerId: string,
  ): Promise<void> {
    const from = await tx.customerWallet.findFirst({
      where: { businessId, customerId: fromCustomerId },
      select: { currency: true },
    });
    if (!from) return;
    const ordered = [fromCustomerId, toCustomerId].sort();
    const locked = new Map<string, WalletRow | null>();
    for (const customerId of ordered) {
      locked.set(
        customerId,
        await lockWallet(tx, {
          businessId,
          customerId,
          currency: from.currency,
          open: customerId === toCustomerId,
        }),
      );
    }
    const source = locked.get(fromCustomerId);
    const target = locked.get(toCustomerId);
    const balance = moneyOf(source?.balance ?? 0);
    if (!source || !target || balance <= 0.004) return;
    if (target.currency !== source.currency) {
      this.invalid(
        'These customers hold store credit in different currencies. Contact support before merging.',
      );
    }
    await moveWalletTx(tx, {
      businessId,
      wallet: source,
      amount: -balance,
      kind: 'merge_out',
    });
    await moveWalletTx(tx, {
      businessId,
      wallet: target,
      amount: balance,
      kind: 'merge_in',
    });
  }

  private invalid(message: string): never {
    throw new ConflictException({ code: 'CUSTOMER_MERGE_INVALID', message });
  }

  /** Side-by-side comparison for the dialog's step 2 (decrypted; M+ only). */
  async preview(businessId: string, survivorId: string, duplicateId: string) {
    if (survivorId === duplicateId)
      this.invalid('Pick two different customers.');
    const rows = await this.prisma.customer.findMany({
      where: {
        businessId,
        id: { in: [survivorId, duplicateId] },
      },
      include: {
        loyaltyAccount: {
          select: {
            points: true,
            lifetimePoints: true,
            loyaltyTier: { select: { name: true } },
          },
        },
        consents: { select: { channel: true, state: true } },
      },
    });
    const s = rows.find((r) => r.id === survivorId);
    const d = rows.find((r) => r.id === duplicateId);
    if (!s || !d) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer not found',
      });
    }
    for (const r of [s, d]) {
      if (r.status === 'erased' || r.status === 'merged') {
        this.invalid('An erased or already merged customer cannot be merged.');
      }
    }
    const [aggs, orderCounts, openOrders, referral] = await Promise.all([
      loadCustomerAggregates(this.prisma, businessId, [s.id, d.id]),
      this.prisma.order.groupBy({
        by: ['customerId'],
        where: {
          businessId,
          customerId: { in: [s.id, d.id] },
          deletedAt: null,
        },
        _count: { _all: true },
      }),
      this.prisma.order.count({
        where: {
          businessId,
          customerId: d.id,
          deletedAt: null,
          status: { notIn: SETTLED_ORDER_STATUSES },
        },
      }),
      this.referralBetween(this.prisma, businessId, s.id, d.id),
    ]);
    const countOf = (id: string) =>
      orderCounts.find((o) => o.customerId === id)?._count._all ?? 0;
    const side = (r: typeof s) => {
      const p = decryptCustomerPii(r);
      return {
        id: r.id,
        name: p.name,
        phone: p.phone,
        phoneMasked: maskPhoneLast4(r.phoneLast4),
        email: p.email ?? null,
        address: p.address ?? null,
        taxId: p.taxId ?? null,
        tags: r.tags,
        notes: r.notes ?? null,
        createdAt: r.createdAt,
        orders: countOf(r.id),
        spendNet: aggs.get(r.id)?.spendNet ?? 0,
        points: r.loyaltyAccount?.points ?? 0,
        tierName: r.loyaltyAccount?.loyaltyTier?.name ?? null,
        emailConsent: (r.consents.find((c) => c.channel === 'email')?.state ??
          null) as ConsentState | null,
      };
    };
    const survivor = side(s);
    const duplicate = side(d);
    return {
      survivor,
      duplicate,
      result: {
        orders: survivor.orders + duplicate.orders,
        points: survivor.points + duplicate.points,
        emailConsent: mergedConsentState(
          survivor.emailConsent,
          duplicate.emailConsent,
        ),
        emailConsentFrom:
          mergedConsentState(survivor.emailConsent, duplicate.emailConsent) ===
          survivor.emailConsent
            ? 'survivor'
            : 'duplicate',
        tags: [...new Set([...survivor.tags, ...duplicate.tags])],
      },
      blockers: {
        openOrders,
        referralBetween: !!referral,
      },
    };
  }

  private referralBetween(
    db: Pick<Tx, 'loyaltyReferral'>,
    businessId: string,
    a: string,
    b: string,
  ) {
    return db.loyaltyReferral.findFirst({
      where: {
        businessId,
        OR: [
          { referrerId: a, referredCustomerId: b },
          { referrerId: b, referredCustomerId: a },
        ],
      },
      select: { id: true },
    });
  }

  async merge(
    businessId: string,
    dto: MergeCustomersDto,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const replay = await this.findReplay(this.prisma, businessId, dto);
    if (replay) return replay;
    if (dto.survivorId === dto.duplicateId)
      this.invalid('Pick two different customers.');

    try {
      return await this.prisma.$transaction(
        (tx) => this.mergeInTx(tx, businessId, dto, viewer, context),
        { timeout: 30_000 },
      );
    } catch (err) {
      // A concurrent replay with the same key won the insert.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const again = await this.findReplay(this.prisma, businessId, dto);
        if (again) return again;
      }
      throw err;
    }
  }

  private async findReplay(
    db: Pick<Tx, 'customerMerge'>,
    businessId: string,
    dto: MergeCustomersDto,
  ) {
    const prior = await db.customerMerge.findUnique({
      where: {
        businessId_idempotencyKey: {
          businessId,
          idempotencyKey: dto.idempotencyKey,
        },
      },
    });
    if (!prior) return null;
    if (
      prior.survivorId !== dto.survivorId ||
      prior.mergedId !== dto.duplicateId
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This merge key was already used for different customers.',
      });
    }
    return {
      mergeId: prior.id,
      survivorId: prior.survivorId,
      mergedId: prior.mergedId,
      moved: prior.moved,
      replayed: true,
    };
  }

  private async mergeInTx(
    tx: Tx,
    businessId: string,
    dto: MergeCustomersDto,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    // Both rows locked in id order, so two merges touching the same pair
    // can't deadlock or interleave.
    await tx.$queryRaw`
      SELECT "id" FROM "customers"
      WHERE "business_id" = ${businessId}
        AND "id" IN (${dto.survivorId}, ${dto.duplicateId})
      ORDER BY "id" FOR UPDATE`;
    const replay = await this.findReplay(tx, businessId, dto);
    if (replay) return replay;

    const rows = await tx.customer.findMany({
      where: {
        businessId,
        id: { in: [dto.survivorId, dto.duplicateId] },
      },
    });
    const sRow = rows.find((r) => r.id === dto.survivorId);
    const dRow = rows.find((r) => r.id === dto.duplicateId);
    if (!sRow || !dRow) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer not found',
      });
    }
    for (const r of [sRow, dRow]) {
      if (r.status === 'erased' || r.status === 'merged') {
        this.invalid('An erased or already merged customer cannot be merged.');
      }
    }
    if (await this.referralBetween(tx, businessId, sRow.id, dRow.id)) {
      throw new ConflictException({
        code: 'CUSTOMER_MERGE_REFERRAL_CONFLICT',
        message:
          'One of these customers referred the other, so they cannot be merged.',
      });
    }
    const open = await tx.order.count({
      where: {
        businessId,
        customerId: dRow.id,
        deletedAt: null,
        status: { notIn: SETTLED_ORDER_STATUSES },
      },
    });
    if (open > 0) {
      throw new ConflictException({
        code: 'CUSTOMER_HAS_OPEN_ORDERS',
        message: 'The duplicate has an open order. Finish or cancel it first.',
        details: { openOrders: open },
      });
    }

    const s = decryptCustomerPii(sRow);
    const d = decryptCustomerPii(dRow);
    // A stored value that failed to decrypt reads as '' in production; never
    // re-encrypt that over the survivor's real data.
    for (const [row, plain] of [
      [sRow, s],
      [dRow, d],
    ] as const) {
      for (const f of ['phone', 'email', 'taxId'] as const) {
        if (row[f] && !plain[f])
          this.invalid(
            'One of these records can’t be read. Contact support before merging.',
          );
      }
    }
    const choices: Record<string, Side> = {};
    for (const f of CUSTOMER_MERGE_FIELDS) {
      choices[f] = pickSide(f, dto.fieldChoices, s, d);
    }
    const mergeId = randomUUID();

    // 1. The duplicate first: mark merged and crypto-erase its PII, which
    //    frees its phone/email index for the survivor to take.
    await tx.customer.update({
      where: { id: dRow.id, businessId },
      data: {
        status: 'merged',
        mergedIntoId: sRow.id,
        // Survivor keeps (or gains) the end-customer link; one link per row.
        endCustomerId: null,
      },
    });
    await eraseCustomerPii(
      tx,
      { businessId, customerIds: [dRow.id] },
      viewer.userId,
    );

    // 2. The survivor: chosen contact fields, union of tags, joined notes.
    const pick = <K extends CustomerMergeField>(f: K) =>
      (choices[f] === 'duplicate' ? d : s)[f];
    const notes = [s.notes, d.notes].filter(
      (n): n is string => !!n && !!n.trim(),
    );
    await tx.customer.update({
      where: { id: sRow.id, businessId },
      data: {
        name: pick('name') as string,
        tags: [...new Set([...sRow.tags, ...dRow.tags])],
        notes: notes.length ? notes.join('\n\n') : null,
        ...(sRow.endCustomerId == null && dRow.endCustomerId
          ? { endCustomerId: dRow.endCustomerId }
          : {}),
        ...buildEncryptedCustomerPii({
          phone: pick('phone') as string,
          email: (pick('email') as string | null) ?? null,
          address: pick('address') ?? null,
          taxId: (pick('taxId') as string | null) ?? null,
        }),
      } as Prisma.CustomerUncheckedUpdateInput,
    });

    // 3. History moves to the survivor.
    // RX-31: the books post each invoice to its customer's Debtors party; the
    // moved orders are re-projected so the survivor's party carries them (a
    // bill on account no longer nets to zero per party).
    const movedOrders = await tx.order.findMany({
      where: { businessId, customerId: dRow.id },
      select: { id: true },
    });
    const orders = await tx.order.updateMany({
      where: { businessId, customerId: dRow.id },
      data: { customerId: sRow.id },
    });
    if (movedOrders.length) {
      await touchAccounting(tx, {
        businessId,
        docType: 'sales_invoice',
        docIds: movedOrders.map((o) => o.id),
      });
    }
    // RX-31: the account follows the bills: receipts and their allocations
    // move with the orders, and the receipts re-post to the survivor's party
    // ledger. The survivor keeps its own credit terms.
    const movedReceipts = await tx.customerReceipt.findMany({
      where: { businessId, customerId: dRow.id },
      select: { id: true },
    });
    if (movedReceipts.length) {
      await tx.customerReceipt.updateMany({
        where: { businessId, customerId: dRow.id },
        data: { customerId: sRow.id },
      });
      await tx.customerReceiptAllocation.updateMany({
        where: { businessId, customerId: dRow.id },
        data: { customerId: sRow.id },
      });
      await touchAccounting(tx, {
        businessId,
        docType: 'customer_receipt',
        docIds: movedReceipts.map((r) => r.id),
      });
    }
    // RX-48: the duplicate's store credit moves to the survivor (two
    // statement lines; the books' Customer wallets total is unchanged, so
    // nothing posts). Both wallets locked in id order.
    await this.mergeWalletsTx(tx, businessId, dRow.id, sRow.id);
    await this.mergeOpeningBalance(tx, businessId, dRow.id, sRow.id);
    const appointments = await tx.appointment.updateMany({
      where: { businessId, customerId: dRow.id },
      data: { customerId: sRow.id },
    });
    // RX-69: the reminder log follows it; its statement links stop.
    await moveDuesReminders(tx, businessId, { from: dRow.id, to: sRow.id });
    // RX-70: the duplicate's estimates follow it.
    await moveEstimates(tx, businessId, { from: dRow.id, to: sRow.id });
    // RX-49: the duplicate's alteration tickets follow it.
    await tx.alterationTicket.updateMany({
      where: { businessId, customerId: dRow.id },
      data: { customerId: sRow.id },
    });
    const recipients = await tx.campaignRecipient.updateMany({
      where: { customerId: dRow.id, campaign: { businessId } },
      data: { customerId: sRow.id },
    });
    // Coupon uses follow the customer, so per-customer limits still count them.
    await tx.couponRedemption.updateMany({
      where: { businessId, customerId: dRow.id },
      data: { customerId: sRow.id },
    });
    const referralsMade = await tx.loyaltyReferral.updateMany({
      where: { businessId, referrerId: dRow.id },
      data: { referrerId: sRow.id },
    });
    // A customer can be referred once per business: the survivor's own
    // referral wins, the duplicate's stays with the anonymised row.
    const survivorReferred = await tx.loyaltyReferral.count({
      where: { businessId, referredCustomerId: sRow.id },
    });
    const referralsReceived = survivorReferred
      ? { count: 0 }
      : await tx.loyaltyReferral.updateMany({
          where: { businessId, referredCustomerId: dRow.id },
          data: { referredCustomerId: sRow.id },
        });

    // 4. Points add up; expiry dates survive (BE-CUS-17, §8).
    const loyalty = await this.mergeLoyalty(
      tx,
      businessId,
      sRow.id,
      dRow.id,
      mergeId,
      viewer,
    );

    // 5. Consent: most restrictive per channel (D16).
    const consent = await this.consents.mergeInto(
      tx,
      businessId,
      sRow.id,
      dRow.id,
      viewer,
    );

    const moved = {
      orders: orders.count,
      appointments: appointments.count,
      recipients: recipients.count,
      referrals: referralsMade.count + referralsReceived.count,
      loyaltyPoints: loyalty.points,
      consentChannels: consent.length,
    };
    const record = await tx.customerMerge.create({
      data: {
        id: mergeId,
        businessId,
        survivorId: sRow.id,
        mergedId: dRow.id,
        moved: moved as object,
        // Field names → which side won. Never the values.
        fieldChoices: choices as object,
        performedBy: viewer.userId,
        idempotencyKey: dto.idempotencyKey,
      },
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId: viewer.userId,
        action: 'customer.merge',
        resource: 'customer',
        resourceId: sRow.id,
        details: { mergedId: dRow.id, mergeId: record.id, moved } as object,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });

    return {
      mergeId: record.id,
      survivorId: sRow.id,
      mergedId: dRow.id,
      moved,
      replayed: false,
    };
  }

  /**
   * RX-45: the duplicate's opening balance follows the account: moved to the
   * survivor, or added to the survivor's (amount and paid), and the opening
   * balances' debtor list is rewritten the same way so the opening entry
   * re-posts on the survivor's party ledger. Ids and amounts only.
   */
  private async mergeOpeningBalance(
    tx: Tx,
    businessId: string,
    duplicateId: string,
    survivorId: string,
  ): Promise<void> {
    const key = (customerId: string) => ({
      businessId_customerId: { businessId, customerId },
    });
    const dup = await tx.customerOpeningBalance.findUnique({
      where: key(duplicateId),
      select: { id: true },
    });
    if (!dup) return;
    // The opening balances' own lock: a post running beside us can't
    // rewrite the customers' openings from an older read.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-opening:${businessId}`}))`;
    await this.mergeOpeningRows(tx, businessId, duplicateId, survivorId);
  }

  private async mergeOpeningRows(
    tx: Tx,
    businessId: string,
    duplicateId: string,
    survivorId: string,
  ): Promise<void> {
    const key = (customerId: string) => ({
      businessId_customerId: { businessId, customerId },
    });
    const dup = await tx.customerOpeningBalance.findUnique({
      where: key(duplicateId),
      select: { id: true, amount: true, paid: true },
    });
    if (!dup) return;
    const surv = await tx.customerOpeningBalance.findUnique({
      where: key(survivorId),
      select: { id: true },
    });
    if (surv) {
      await tx.customerOpeningBalance.update({
        where: { id: surv.id },
        data: {
          amount: { increment: dup.amount },
          paid: { increment: dup.paid },
        },
      });
      await tx.customerOpeningBalance.delete({ where: { id: dup.id } });
    } else {
      await tx.customerOpeningBalance.update({
        where: { id: dup.id },
        data: { customerId: survivorId },
      });
    }
    const opening = await tx.ledgerOpening.findUnique({
      where: { businessId },
      select: { id: true, debtors: true },
    });
    if (!opening || !Array.isArray(opening.debtors)) return;
    const merged = new Map<string, Prisma.Decimal>();
    for (const row of opening.debtors as Array<{
      customerId?: unknown;
      amount?: unknown;
    }>) {
      if (typeof row?.customerId !== 'string') continue;
      const id = row.customerId === duplicateId ? survivorId : row.customerId;
      merged.set(
        id,
        (merged.get(id) ?? new Prisma.Decimal(0)).plus(
          new Prisma.Decimal(String(row.amount ?? 0)),
        ),
      );
    }
    await tx.ledgerOpening.update({
      where: { id: opening.id },
      data: {
        debtors: [...merged].map(([customerId, amount]) => ({
          customerId,
          amount: amount.toFixed(2),
        })),
      },
    });
    await touchAccounting(tx, {
      businessId,
      docType: 'opening_balance',
      docIds: [opening.id],
    });
  }

  /**
   * Move the duplicate's points to the survivor (§8, D16). With no survivor
   * account the duplicate's account is simply re-pointed. Otherwise every
   * ledger row of the duplicate moves to the survivor's account unchanged
   * (dates, expiry, order ids, keys), so later refund reversals, earn dedupe
   * and expiry all find them where the points now are, and expiry nets
   * reversals exactly as before. Two zero-point markers (`merge_out` on the
   * duplicate, `merge_in` on the survivor) record the move in each ledger.
   * Balance and lifetime add (a negative balance moves too); the higher tier
   * is kept.
   */
  private async mergeLoyalty(
    tx: Tx,
    businessId: string,
    survivorId: string,
    duplicateId: string,
    mergeId: string,
    viewer: CustomerViewer,
  ): Promise<{ points: number }> {
    const accounts = await tx.loyaltyAccount.findMany({
      where: {
        businessId,
        customerId: { in: [survivorId, duplicateId] },
      },
      include: { loyaltyTier: { select: { minPoints: true } } },
      orderBy: { id: 'asc' },
    });
    for (const a of accounts) {
      await tx.$queryRaw`SELECT "id" FROM "loyalty_accounts" WHERE "id" = ${a.id} FOR UPDATE`;
    }
    const sAcc = accounts.find((a) => a.customerId === survivorId);
    const dAcc = accounts.find((a) => a.customerId === duplicateId);
    if (!dAcc) return { points: 0 };
    if (!sAcc) {
      await tx.loyaltyAccount.update({
        where: { id: dAcc.id },
        data: { customerId: survivorId },
      });
      return { points: dAcc.points };
    }

    // Re-read under the lock.
    const [sNow, dNow] = await Promise.all([
      tx.loyaltyAccount.findUniqueOrThrow({ where: { id: sAcc.id } }),
      tx.loyaltyAccount.findUniqueOrThrow({ where: { id: dAcc.id } }),
    ]);
    const moved = await tx.loyaltyTransaction.updateMany({
      where: { loyaltyAccountId: dNow.id },
      data: { loyaltyAccountId: sNow.id },
    });
    const note = `${dNow.points} points and ${moved.count} ledger rows`;
    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: dNow.id,
        businessId,
        sourceType: 'merge',
        type: 'merge_out',
        points: 0,
        balance: 0,
        idempotencyKey: mergeKeys.out(mergeId),
        description: `Merged into another customer (${note})`,
        createdBy: viewer.userId,
      },
    });
    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: sNow.id,
        businessId,
        sourceType: 'merge',
        type: 'merge_in',
        points: 0,
        balance: sNow.points + dNow.points,
        idempotencyKey: mergeKeys.in(mergeId, 0),
        description: `Merged from duplicate (${note})`,
        createdBy: viewer.userId,
      },
    });

    const sMin = sAcc.loyaltyTier?.minPoints ?? -1;
    const dMin = dAcc.loyaltyTier?.minPoints ?? -1;
    const higherTierId =
      dMin > sMin ? dAcc.tierId : (sAcc.tierId ?? dAcc.tierId);

    await tx.loyaltyAccount.update({
      where: { id: sNow.id },
      data: {
        points: { increment: dNow.points },
        lifetimePoints: { increment: dNow.lifetimePoints },
        tierId: higherTierId,
      },
    });
    await tx.loyaltyAccount.update({
      where: { id: dNow.id },
      data: { points: 0, lifetimePoints: 0 },
    });
    return { points: dNow.points };
  }
}
