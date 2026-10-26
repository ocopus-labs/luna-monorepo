import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  canRecordVendorPayment,
  defaultVendorPaymentSource,
  formatPurchaseBillNumber,
  formatVendorPaymentNumber,
  vendorPaymentSourceAllowed,
  type VendorPaymentMethod,
  type VendorPaymentSource,
  type VendorPaymentTarget,
} from '@ocopus/domain';
import { enqueueAccounting } from 'src/lib/accounting';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import { CashDrawerService } from 'src/modules/cash-drawer';
import { PrismaService } from 'src/modules/prisma';
import {
  amountOf,
  billOutstanding,
  openingOutstanding,
  planAllocations,
  type AllocationPlan,
  type AllocationRequest,
  type OpenItem,
} from './vendor-payment-core';
import type {
  ApplyVendorPaymentDto,
  CreateVendorPaymentDto,
  VendorPaymentAllocationInputDto,
  VendorPaymentDto,
} from './dto';
import type { PurchaseActor } from './purchase-order.service';

type Tx = Prisma.TransactionClient;

const PAYMENT_INCLUDE = {
  supplier: { select: { id: true, name: true } },
  allocations: {
    orderBy: [{ createdAt: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      bill: { select: { number: true, supplierInvoiceNo: true } },
    },
  },
} satisfies Prisma.VendorPaymentInclude;

type LoadedPayment = Prisma.VendorPaymentGetPayload<{
  include: typeof PAYMENT_INCLUDE;
}>;

interface LockedSupplier {
  id: string;
  name: string;
  opening_balance: Prisma.Decimal;
  opening_paid: Prisma.Decimal;
  opening_balance_on: Date | null;
  created_at: Date;
}

interface LockedBill {
  id: string;
  number: number;
  supplier_invoice_date: Date;
  due_date: Date;
  total_amount: Prisma.Decimal;
  paid_amount: Prisma.Decimal;
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: Decimal | string | number) => dec(v).toFixed(2);

/**
 * Vendor payments (RX-07, retail-erp-plan §6 lane A): money paid to a
 * supplier, allocated to their posted bills and opening payable, the rest an
 * advance applied later. The arithmetic is `vendor-payment-core.ts`.
 *
 * Every query is scoped by `businessId`. Recording a payment is one
 * transaction: a per-business advisory lock (the `VP-` number), the supplier
 * row `FOR UPDATE` (its opening payable and every payment to it serialise
 * here; bill and return entry take it `FOR SHARE`, so the opening can't be
 * edited under them), then the bills it may pay `FOR UPDATE` in id order
 * (the row purchase returns lock first, so a debit note and an allocation
 * on one bill never both read the old outstanding), then, for a payment
 * from the till, the open drawer session (`FOR UPDATE`, the lock close
 * takes). What a bill still owes is read on those locked rows. Then the
 * payment, its allocations, the bills' `paid_amount` and the supplier's
 * `opening_paid` counters, the drawer `payout`, `enqueueAccounting
 * (vendor_payment)` and the audit row (ids and amounts only). Idempotent on
 * its key; the same key with a different body is a 409. A payment stands
 * once recorded.
 *
 * Applying an advance later moves no money: it allocates what is left of
 * the payment under the same locks (plus the payment row), so it enqueues
 * nothing for the books (a payment debits the supplier's account whole;
 * which bill it settles is the sub-ledger's business).
 *
 * **Cash drawer rule.** A cash payment from `cash_drawer` is a `payout` in
 * the open drawer session, so the drawer's expected cash goes down by it and
 * close reconciles it; it must be dated today and an open session is
 * required (409 `VENDOR_PAYMENT_DRAWER_CLOSED` otherwise, nothing written).
 * `cash_in_hand` (office cash, the safe) and the bank move no drawer.
 */
@Injectable()
export class VendorPaymentService {
  private readonly logger = new Logger(VendorPaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly drawers: CashDrawerService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────

  async list(
    businessId: string,
    options: {
      supplierId?: string;
      method?: string;
      q?: string;
      advance?: boolean;
      limit: number;
      offset: number;
    },
  ): Promise<{ payments: VendorPaymentDto[]; total: number }> {
    const q = options.q?.trim();
    const vp = q ? /^vp-?0*(\d+)$/i.exec(q) : null;
    const where: Prisma.VendorPaymentWhereInput = {
      businessId,
      ...(options.supplierId && { supplierId: options.supplierId }),
      ...(options.method && { method: options.method }),
      ...(q && {
        OR: [
          ...(vp ? [{ number: Number(vp[1]) }] : []),
          { reference: { contains: q, mode: 'insensitive' } },
          {
            supplier: {
              businessId,
              name: { contains: q, mode: 'insensitive' },
            },
          },
        ],
      }),
    };
    if (options.advance) {
      // An advance is left on it: allocated < amount (a column comparison).
      const ids = await this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "vendor_payments"
         WHERE "business_id" = ${businessId}
           AND "allocated_amount" < "amount"
           ${options.supplierId ? Prisma.sql`AND "supplier_id" = ${options.supplierId}` : Prisma.empty}`;
      where.id = { in: ids.map((r) => r.id) };
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.vendorPayment.findMany({
        where,
        include: PAYMENT_INCLUDE,
        orderBy: [{ paidOn: 'desc' }, { number: 'desc' }],
        take: options.limit,
        skip: options.offset,
      }),
      this.prisma.vendorPayment.count({ where }),
    ]);
    return { payments: rows.map((r) => this.view(r)), total };
  }

  async findById(businessId: string, id: string): Promise<VendorPaymentDto> {
    const row = await this.prisma.vendorPayment.findFirst({
      where: { id, businessId },
      include: PAYMENT_INCLUDE,
    });
    if (!row) throw this.notFound();
    return this.view(row);
  }

  // ── Record a payment ─────────────────────────────────────────────────

  async create(
    businessId: string,
    dto: CreateVendorPaymentDto,
    actor: PurchaseActor,
  ): Promise<{ payment: VendorPaymentDto; idempotentReplay?: boolean }> {
    this.assertCanRecord(actor);
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ vendorPayment: body });
    if (idempotencyKey) {
      const prior = await this.replayOf(
        businessId,
        idempotencyKey,
        requestHash,
      );
      if (prior) return prior;
    }
    const prep = await this.prepare(businessId, dto);
    const requested = dto.allocations ? requestsOf(dto.allocations) : null;

    let id: string;
    try {
      id = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`vpay:${businessId}`}))`;
        const supplier = await this.lockSupplier(
          tx,
          businessId,
          dto.supplierId,
        );
        const open = await this.openItems(
          tx,
          businessId,
          supplier,
          requested,
          prep.timeZone,
        );
        const plan = planAllocations(prep.amount, open, requested);
        const drawerSessionId =
          prep.paidFrom === 'cash_drawer'
            ? await this.lockOpenDrawer(tx, businessId)
            : null;
        const [{ next }] = await tx.$queryRaw<{ next: number }[]>`
          SELECT coalesce(max("number"), 0)::int + 1 AS next
            FROM "vendor_payments" WHERE "business_id" = ${businessId}`;
        const number = Number(next);
        const paymentId = randomUUID();
        await tx.vendorPayment.create({
          select: { id: true },
          data: {
            id: paymentId,
            businessId,
            number,
            supplierId: supplier.id,
            paidOn: new Date(`${prep.paidOn}T00:00:00.000Z`),
            method: prep.method,
            paidFrom: prep.paidFrom,
            reference: prep.reference,
            amount: prep.amount.toFixed(2),
            allocatedAmount: plan.allocated.toFixed(2),
            currency: prep.currency,
            drawerSessionId,
            note: prep.note,
            idempotencyKey: idempotencyKey ?? null,
            requestHash,
            createdBy: actor.userId,
            createdByName: actor.name,
          },
        });
        await this.writeAllocations(
          tx,
          businessId,
          supplier.id,
          paymentId,
          plan,
          actor,
          null,
        );
        if (drawerSessionId) {
          const recorded = await this.drawers.recordTransaction(
            businessId,
            {
              id: randomUUID(),
              type: 'payout',
              amount: Number(prep.amount.toFixed(2)),
              description: `Supplier payment ${formatVendorPaymentNumber(number)}`,
              vendorPaymentId: paymentId,
              performedBy: actor.userId,
              performedAt: new Date().toISOString(),
            },
            tx,
          );
          if (!recorded) throw drawerClosed();
        }
        await enqueueAccounting(tx, {
          businessId,
          docType: 'vendor_payment',
          docId: paymentId,
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'vendor_payment',
            resourceId: paymentId,
            details: {
              action: 'vendor_paid',
              paymentNumber: formatVendorPaymentNumber(number),
              supplierId: supplier.id,
              method: prep.method,
              paidFrom: prep.paidFrom,
              amount: prep.amount.toFixed(2),
              allocated: plan.allocated.toFixed(2),
              allocations: plan.allocations.length,
              ...(drawerSessionId && { drawerSessionId }),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return paymentId;
      });
    } catch (err) {
      // The same key twice at once: the first committed and the second hit
      // the unique index (or waited on the supplier lock): replay it.
      if (idempotencyKey) {
        const prior = await this.replayOf(
          businessId,
          idempotencyKey,
          requestHash,
        );
        if (prior) return prior;
      }
      throw err;
    }
    const payment = await this.findById(businessId, id);
    this.logger.log(
      `Vendor payment ${payment.paymentNumber} (${payment.method}) for ${businessId}`,
    );
    return { payment };
  }

  // ── Apply an advance ─────────────────────────────────────────────────

  async apply(
    businessId: string,
    paymentId: string,
    dto: ApplyVendorPaymentDto,
    actor: PurchaseActor,
  ): Promise<{ payment: VendorPaymentDto; idempotentReplay?: boolean }> {
    this.assertCanRecord(actor);
    const { idempotencyKey, ...body } = dto;
    const requestHash = requestFingerprint({ apply: body, paymentId });
    const head = await this.prisma.vendorPayment.findFirst({
      where: { id: paymentId, businessId },
      select: { id: true, supplierId: true },
    });
    if (!head) throw this.notFound();
    const biz = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    const timeZone = tzOf(biz?.timezone);
    const requested = dto.allocations ? requestsOf(dto.allocations) : null;

    const replayed = await this.prisma.$transaction(async (tx) => {
      const supplier = await this.lockSupplier(tx, businessId, head.supplierId);
      const [locked] = await tx.$queryRaw<
        Array<{ amount: Prisma.Decimal; allocated_amount: Prisma.Decimal }>
      >`SELECT "amount", "allocated_amount" FROM "vendor_payments"
         WHERE "business_id" = ${businessId} AND "id" = ${paymentId} FOR UPDATE`;
      if (!locked) throw this.notFound();
      if (idempotencyKey) {
        const prior = await tx.vendorPaymentAllocation.findFirst({
          where: { businessId, paymentId, idempotencyKey },
          select: { requestHash: true },
        });
        if (prior) {
          if (prior.requestHash !== requestHash) throw keyReused();
          return true;
        }
      }
      const left = dec(locked.amount).sub(dec(locked.allocated_amount));
      if (left.lte(0)) throw nothingToApply();
      const open = await this.openItems(
        tx,
        businessId,
        supplier,
        requested,
        timeZone,
      );
      const plan = planAllocations(left, open, requested);
      if (plan.allocations.length === 0) throw nothingToApply();
      await this.writeAllocations(
        tx,
        businessId,
        supplier.id,
        paymentId,
        plan,
        actor,
        idempotencyKey ? { key: idempotencyKey, hash: requestHash } : null,
      );
      await tx.$executeRaw`UPDATE "vendor_payments" SET
          "allocated_amount" = "allocated_amount" + ${plan.allocated.toFixed(2)}::numeric,
          "updated_at" = now()
        WHERE "business_id" = ${businessId} AND "id" = ${paymentId}`;
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'UPDATE',
          resource: 'vendor_payment',
          resourceId: paymentId,
          details: {
            action: 'advance_applied',
            supplierId: supplier.id,
            applied: plan.allocated.toFixed(2),
            allocations: plan.allocations.length,
          } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
      return false;
    });
    const payment = await this.findById(businessId, paymentId);
    return replayed ? { payment, idempotentReplay: true } : { payment };
  }

  // ── Internals ────────────────────────────────────────────────────────

  private assertCanRecord(actor: PurchaseActor): void {
    // No role = the system or an owner-scoped agent.
    if (actor.role != null && !canRecordVendorPayment(actor.role)) {
      throw new ForbiddenException({
        code: 'ROLE_REQUIRED',
        message: 'Only a manager can record a payment to a supplier.',
        details: { required: 'manager' },
      });
    }
  }

  /** Everything about the payment that doesn't depend on locked rows. */
  private async prepare(
    businessId: string,
    dto: CreateVendorPaymentDto,
  ): Promise<{
    amount: Decimal;
    method: VendorPaymentMethod;
    paidFrom: VendorPaymentSource;
    reference: string | null;
    paidOn: string;
    note: string | null;
    currency: string;
    timeZone: string;
  }> {
    const [biz, supplier] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { timezone: true, currency: true },
      }),
      this.prisma.supplier.findFirst({
        where: { id: dto.supplierId, businessId },
        select: { id: true },
      }),
    ]);
    if (!biz) throw new NotFoundException('Business not found');
    if (!supplier) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVALID',
        message: 'That supplier is not on this business. Pick another.',
        details: { field: 'supplierId' },
      });
    }
    const timeZone = tzOf(biz.timezone);
    const today = formatDateOnlyInTz(new Date(), timeZone);
    const method = dto.method;
    const paidFrom = dto.paidFrom ?? defaultVendorPaymentSource(method);
    if (!vendorPaymentSourceAllowed(method, paidFrom)) {
      throw invalidPayment(
        'paidFrom',
        method === 'cash'
          ? 'Cash comes from the cash drawer or cash in hand.'
          : 'A bank transfer, UPI or cheque payment comes from the bank.',
      );
    }
    const reference = dto.reference?.trim() || null;
    if (method === 'cheque' && !reference) {
      throw invalidPayment('reference', 'Enter the cheque number.');
    }
    const paidOn = dto.paidOn ?? today;
    const asDate = new Date(`${paidOn}T00:00:00.000Z`);
    if (Number.isNaN(asDate.getTime()) || dateKey(asDate) !== paidOn) {
      throw invalidPayment('paidOn', 'Use a real date like 2026-04-01.');
    }
    if (paidOn > today) {
      throw invalidPayment('paidOn', 'A payment can’t be dated in the future.');
    }
    if (paidFrom === 'cash_drawer' && paidOn !== today) {
      throw invalidPayment(
        'paidOn',
        'Cash from the drawer is paid today. Pick cash in hand for an earlier payment.',
      );
    }
    return {
      amount: amountOf(dto.amount),
      method,
      paidFrom,
      reference,
      paidOn,
      note: dto.note?.trim() || null,
      currency: biz.currency || 'INR',
      timeZone,
    };
  }

  private async lockSupplier(
    tx: Tx,
    businessId: string,
    supplierId: string,
  ): Promise<LockedSupplier> {
    const [row] = await tx.$queryRaw<LockedSupplier[]>`
      SELECT "id", "name", "opening_balance", "opening_paid", "opening_balance_on", "created_at"
        FROM "suppliers"
       WHERE "business_id" = ${businessId} AND "id" = ${supplierId}
         FOR UPDATE`;
    if (!row) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVALID',
        message: 'That supplier is not on this business. Pick another.',
        details: { field: 'supplierId' },
      });
    }
    return row;
  }

  /**
   * The targets a payment may pay, on locked rows: the named bills (or, for
   * oldest-first, every posted bill of the supplier not yet paid in full)
   * `FOR UPDATE` in id order, their debit notes summed after the lock, and
   * the opening payable (from the locked supplier row).
   */
  private async openItems(
    tx: Tx,
    businessId: string,
    supplier: LockedSupplier,
    requested: readonly AllocationRequest[] | null,
    timeZone: string,
  ): Promise<OpenItem[]> {
    const named =
      requested === null
        ? null
        : [
            ...new Set(
              requested.flatMap((r) =>
                r.target === 'bill' && r.billId ? [r.billId] : [],
              ),
            ),
          ];
    const bills: LockedBill[] =
      named === null
        ? await tx.$queryRaw<LockedBill[]>`
            SELECT "id", "number", "supplier_invoice_date", "due_date", "total_amount", "paid_amount"
              FROM "purchase_bills"
             WHERE "business_id" = ${businessId} AND "supplier_id" = ${supplier.id}
               AND "status" = 'posted' AND "paid_amount" < "total_amount"
             ORDER BY "id" FOR UPDATE`
        : named.length
          ? await tx.$queryRaw<LockedBill[]>`
              SELECT "id", "number", "supplier_invoice_date", "due_date", "total_amount", "paid_amount"
                FROM "purchase_bills"
               WHERE "business_id" = ${businessId} AND "supplier_id" = ${supplier.id}
                 AND "status" = 'posted' AND "id" IN (${Prisma.join(named)})
               ORDER BY "id" FOR UPDATE`
          : [];
    const returned = new Map<string, Decimal>();
    if (bills.length) {
      const sums = await tx.$queryRaw<
        Array<{ bill_id: string; total: Prisma.Decimal }>
      >`SELECT "bill_id", sum("total_amount") AS total FROM "purchase_returns"
         WHERE "business_id" = ${businessId}
           AND "bill_id" IN (${Prisma.join(bills.map((b) => b.id))})
         GROUP BY "bill_id"`;
      for (const s of sums) returned.set(s.bill_id, dec(s.total));
    }
    const items: OpenItem[] = bills.map((b) => ({
      target: 'bill' as const,
      billId: b.id,
      dueDate: dateKey(b.due_date),
      docDate: dateKey(b.supplier_invoice_date),
      number: b.number,
      outstanding: billOutstanding(
        dec(b.total_amount),
        returned.get(b.id) ?? ZERO,
        dec(b.paid_amount),
      ),
    }));
    const opening = openingOutstanding(
      dec(supplier.opening_balance),
      dec(supplier.opening_paid),
    );
    if (opening.gt(0)) {
      const on = supplier.opening_balance_on
        ? dateKey(supplier.opening_balance_on)
        : formatDateOnlyInTz(supplier.created_at, timeZone);
      items.push({
        target: 'opening',
        billId: null,
        dueDate: on,
        docDate: on,
        number: 0,
        outstanding: opening,
      });
    }
    return items;
  }

  private async lockOpenDrawer(tx: Tx, businessId: string): Promise<string> {
    const [row] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "cash_drawer_sessions"
       WHERE "business_id" = ${businessId} AND "status" = 'open'
       ORDER BY "opened_at" DESC LIMIT 1 FOR UPDATE`;
    if (!row) throw drawerClosed();
    return row.id;
  }

  private async writeAllocations(
    tx: Tx,
    businessId: string,
    supplierId: string,
    paymentId: string,
    plan: AllocationPlan,
    actor: PurchaseActor,
    key: { key: string; hash: string } | null,
  ): Promise<void> {
    if (!plan.allocations.length) return;
    await tx.vendorPaymentAllocation.createMany({
      data: plan.allocations.map((a, i) => ({
        businessId,
        sortOrder: i,
        paymentId,
        supplierId,
        target: a.target,
        billId: a.billId,
        amount: a.amount.toFixed(2),
        idempotencyKey: key?.key ?? null,
        requestHash: key?.hash ?? null,
        createdBy: actor.userId,
      })),
    });
    for (const a of plan.allocations) {
      if (a.target === 'bill' && a.billId) {
        await tx.$executeRaw`UPDATE "purchase_bills" SET
            "paid_amount" = "paid_amount" + ${a.amount.toFixed(2)}::numeric
          WHERE "business_id" = ${businessId} AND "id" = ${a.billId}`;
      } else {
        await tx.$executeRaw`UPDATE "suppliers" SET
            "opening_paid" = "opening_paid" + ${a.amount.toFixed(2)}::numeric
          WHERE "business_id" = ${businessId} AND "id" = ${supplierId}`;
      }
    }
  }

  private notFound() {
    return new NotFoundException({
      code: 'VENDOR_PAYMENT_NOT_FOUND',
      message: 'That payment isn’t on this business.',
    });
  }

  private async replayOf(
    businessId: string,
    key: string,
    requestHash: string,
  ): Promise<{ payment: VendorPaymentDto; idempotentReplay: true } | null> {
    const prior = await this.prisma.vendorPayment.findFirst({
      where: { businessId, idempotencyKey: key },
      select: { id: true, requestHash: true },
    });
    if (!prior) return null;
    if (prior.requestHash !== requestHash) throw keyReused();
    return {
      payment: await this.findById(businessId, prior.id),
      idempotentReplay: true,
    };
  }

  private view(r: LoadedPayment): VendorPaymentDto {
    const amount = dec(r.amount);
    const allocated = dec(r.allocatedAmount);
    return {
      id: r.id,
      paymentNumber: formatVendorPaymentNumber(r.number),
      supplier: { id: r.supplier.id, name: r.supplier.name },
      paidOn: dateKey(r.paidOn),
      method: r.method as VendorPaymentMethod,
      paidFrom: r.paidFrom as VendorPaymentSource,
      reference: r.reference,
      amount: money(amount),
      allocatedAmount: money(allocated),
      unallocatedAmount: money(amount.sub(allocated)),
      currency: r.currency,
      note: r.note,
      allocations: r.allocations.map((a) => ({
        id: a.id,
        target: a.target as VendorPaymentTarget,
        billId: a.billId,
        billNumber: a.bill ? formatPurchaseBillNumber(a.bill.number) : null,
        supplierInvoiceNo: a.bill?.supplierInvoiceNo ?? null,
        amount: money(a.amount),
        createdAt: a.createdAt.toISOString(),
      })),
      createdByName: r.createdByName,
      createdAt: r.createdAt.toISOString(),
    };
  }
}

function tzOf(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}

function requestsOf(
  input: readonly VendorPaymentAllocationInputDto[],
): AllocationRequest[] {
  return input.map((a) => ({
    target: a.target,
    billId: a.target === 'bill' ? (a.billId ?? null) : null,
    amount: amountOf(a.amount),
  }));
}

function invalidPayment(field: string, message: string) {
  return new UnprocessableEntityException({
    code: 'VENDOR_PAYMENT_INVALID',
    message,
    details: { field },
  });
}

function drawerClosed() {
  return new ConflictException({
    code: 'VENDOR_PAYMENT_DRAWER_CLOSED',
    message:
      'The cash drawer isn’t open. Open it, or record this as paid from cash in hand.',
  });
}

function keyReused() {
  return new ConflictException({
    code: 'IDEMPOTENCY_KEY_REUSED',
    message:
      'This key was already used for a different payment. Start a new payment.',
  });
}

function nothingToApply() {
  return new UnprocessableEntityException({
    code: 'VENDOR_PAYMENT_ALLOCATION_INVALID',
    message: 'Nothing is left to apply: no advance, or no bill still owes.',
    details: { reason: 'nothing' },
  });
}
