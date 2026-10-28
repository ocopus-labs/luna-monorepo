import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ALTERATION_LIMITS,
  ALTERATION_OPEN_STATUSES,
  canMoveAlteration,
  isOpenAlteration,
  type AlterationStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { MenuService } from 'src/modules/menu';
import { OrderService } from 'src/modules/order';
import { AuditLogService } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { formatDateOnlyInTz, scrubContactDetails } from 'src/lib/common/utils';
import { storeTimeZone } from 'src/lib/common/utils/store-hours.util';
import {
  CLOSED_ORDER_STATUSES,
  alterationChargeInvalid,
  alterationChargeState,
  alterationInvalid,
  alterationLineInvalid,
  checkDueDate,
  liveLine,
  normalizeTailor,
} from 'src/lib/alterations';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import { AlterationNotifierService } from './alteration-notifier.service';
import {
  billableChargeItem,
  chargeLineMenuItemId,
  chargeBillKey,
  createdAuditDetails,
  customerHop,
  firstLineId,
  isUniqueViolation,
  lineTaken,
  needsBill,
  serviceItem,
  ticketCreateData,
  ticketFields,
  type CatalogItemLite,
  type ChargeBill,
  type NewTicket,
  type TicketCharge,
} from './alteration-create';
import {
  editDetails,
  editSchedule,
  emptyEdit,
  type TicketEdit,
} from './alteration-edit';
import {
  boardFilter,
  columnCounts,
  dueTodayFilter,
  listScope,
  listWhere,
  overdueFilter,
} from './alteration-list-query';
import {
  presentIds,
  ticketDto,
  type CustomerLite,
  type OrderLite,
  type Ticket,
} from './alteration-present';
import type {
  AlterationChargeInputDto,
  AlterationListQueryDto,
  AlterationListResponseDto,
  AlterationTicketDto,
  CreateAlterationDto,
  UpdateAlterationDto,
} from './dto/alteration.dto';

/** Who is acting, as the controller read it. */
export interface AlterationActor {
  userId: string;
  name: string | null;
  role: string | null;
  context?: { ipAddress?: string; userAgent?: string };
}

type Tx = Prisma.TransactionClient;

const notFound = () =>
  new NotFoundException({
    code: 'ALTERATION_NOT_FOUND',
    message: 'That alteration ticket was not found.',
  });

const statusInvalid = (status: string, to: string, message: string) =>
  new ConflictException({
    code: 'ALTERATION_STATUS_INVALID',
    message,
    details: { status, to },
  });

const MANAGER_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

const CLOSED_TICKET: readonly string[] = ['collected', 'cancelled'];

const MOVED_MEANWHILE = 'This ticket moved meanwhile. Reload and try again.';

const isClosedSale = (status: string): boolean =>
  (CLOSED_ORDER_STATUSES as readonly string[]).includes(status);

const isManager = (actor: AlterationActor): boolean =>
  MANAGER_ROLES.includes(actor.role ?? '');

const balanceDue = (bill: { id: string; balanceDue: Prisma.Decimal }) =>
  new ConflictException({
    code: 'ALTERATION_BALANCE_DUE',
    message:
      'The alteration charge is still unpaid. Take the payment on its bill, then collect.',
    details: {
      orderId: bill.id,
      balanceDue: roundMoney(Number(bill.balanceDue)),
    },
  });

const chargeVoid = (orderId: string) =>
  new ConflictException({
    code: 'ALTERATION_CHARGE_VOID',
    message:
      'The alteration charge was cancelled or refunded. A manager can hand the garment back without it.',
    details: { orderId },
  });

/**
 * A charge that stands needs no waiver; money due is a 409 (take the payment
 * first); a void charge is a 409 unless a manager waives it (true).
 */
function waiverFor(c: {
  state: string;
  bill: { id: string; balanceDue: Prisma.Decimal } | null;
  chargeOrderId: string;
  mayWaive: boolean;
}): boolean {
  if (c.state === 'due' && c.bill) throw balanceDue(c.bill);
  if (c.state !== 'void') return false;
  if (!c.mayWaive) throw chargeVoid(c.chargeOrderId);
  return true;
}

/** What the separate charge bill is opened with. */
interface ChargeBillRequest {
  idempotencyKey: string;
  customerId: string | null;
  item: CatalogItemLite;
}

/** The ids-only details of a collect / cancel audit row. */
const chargeDetails = (row: Ticket) => ({
  ticketNumber: row.ticketNumber,
  chargeOrderId: row.chargeOrderId,
});

/** The sale a garment is taken in on (its lines and customer). */
interface SaleLite {
  id: string;
  status: string;
  items: unknown;
  customerId: string | null;
}

/** A conditional write that must hit exactly the one ticket. */
interface GuardedWrite {
  where: Prisma.AlterationTicketWhereInput;
  data: Prisma.AlterationTicketUpdateManyMutationInput;
  conflict: () => Error;
}

/** One `audit_logs` row about a ticket (ids only). */
interface TicketAudit {
  action: string;
  id: string;
  details: Record<string, unknown>;
}

/**
 * Alteration tickets (RX-49, retail-erp-plan §6 M2 lane T). See
 * `@ocopus/domain` alterations.ts for the rules and the GST of the charge.
 *
 * Every query is scoped by `businessId`; a ticket, an order, a customer or a
 * tailor of another business is "not found" / invalid, never read. Writes
 * are online only. The charge is never an amount from the request: a `line`
 * charge is a catalog service line the server already priced on the bill; a
 * `separate` charge is a bill this service opens through
 * `OrderService.createOrder` (the server prices and taxes it from the
 * catalog, the normal payment flow settles it).
 */
@Injectable()
export class AlterationService {
  private readonly logger = new Logger(AlterationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly menu: MenuService,
    private readonly orders: OrderService,
    private readonly audit: AuditLogService,
    private readonly notifier: AlterationNotifierService,
  ) {}

  // ── Reads ────────────────────────────────────────────────────────────

  /** The business's calendar date (YYYY-MM-DD) in its own time zone. */
  private async today(businessId: string): Promise<string> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    return formatDateOnlyInTz(new Date(), storeTimeZone(row?.timezone));
  }

  async list(
    businessId: string,
    query: AlterationListQueryDto,
  ): Promise<AlterationListResponseDto> {
    const today = await this.today(businessId);
    const todayDate = new Date(`${today}T00:00:00Z`);
    const since = new Date(
      Date.now() - (query.collectedDays ?? 7) * 86_400_000,
    );
    const scope = listScope(businessId, query);
    const board = boardFilter(query, since);
    const [rows, grouped, dueToday, overdue, tailors] = await Promise.all([
      this.prisma.alterationTicket.findMany({
        where: listWhere(scope, board, query, todayDate),
        orderBy: [{ dueDate: 'asc' }, { ticketNumber: 'asc' }],
        take: query.limit ?? ALTERATION_LIMITS.pageMax,
      }),
      this.prisma.alterationTicket.groupBy({
        by: ['status'],
        where: { AND: [scope, board] },
        _count: { _all: true },
      }),
      this.prisma.alterationTicket.count({
        where: { AND: [scope, dueTodayFilter(todayDate)] },
      }),
      this.prisma.alterationTicket.count({
        where: { AND: [scope, overdueFilter(todayDate)] },
      }),
      this.teamTailors(businessId),
    ]);
    return {
      tickets: await this.present(businessId, rows, today, { detail: false }),
      counts: columnCounts(grouped),
      dueToday,
      overdue,
      today,
      tailors: tailors.map((t) => ({
        userId: t.userId,
        name: t.user?.name ?? '',
      })),
    };
  }

  /** Active team members, for the tailor picker and filter. */
  private teamTailors(businessId: string) {
    return this.prisma.businessUser.findMany({
      where: { businessId, status: 'active' },
      select: { userId: true, user: { select: { name: true } } },
      orderBy: { joinedAt: 'asc' },
    });
  }

  /**
   * One ticket. `detail` opens the measurements and notes: the counter
   * (STAFF+) needs them; the accountant reads status and charge only.
   */
  async get(
    businessId: string,
    id: string,
    opts: { detail?: boolean } = {},
  ): Promise<AlterationTicketDto> {
    const row = await this.owned(businessId, id);
    const [ticket] = await this.present(
      businessId,
      [row],
      await this.today(businessId),
      { detail: opts.detail !== false },
    );
    return ticket;
  }

  private async owned(
    businessId: string,
    id: string,
    db: Pick<Tx, 'alterationTicket'> = this.prisma,
  ): Promise<Ticket> {
    const row = await db.alterationTicket.findFirst({
      where: { id, businessId },
    });
    if (!row) throw notFound();
    return row;
  }

  /** Rows → DTOs, with their bills, customers and tailors read in batches. */
  private async present(
    businessId: string,
    rows: Ticket[],
    today: string,
    opts: { detail: boolean },
  ): Promise<AlterationTicketDto[]> {
    if (rows.length === 0) return [];
    const ids = presentIds(rows);
    const [orders, customers, users] = await Promise.all([
      this.ticketOrders(businessId, ids.orderIds),
      this.ticketCustomers(businessId, ids.customerIds),
      this.ticketTailors(businessId, ids.tailorIds),
    ]);
    const returned = await this.returnedQty(businessId, ids.chargeLineIds);
    const ctx = {
      orderById: new Map<string, OrderLite>(orders.map((o) => [o.id, o])),
      customerById: new Map(customers.map((c) => [c.id, c])),
      tailorById: new Map(users.map((u) => [u.userId, u.user?.name ?? ''])),
      returned,
      today,
      detail: opts.detail,
    };
    return rows.map((r) => ticketDto(r, ctx));
  }

  private ticketOrders(businessId: string, ids: string[]) {
    return this.prisma.order.findMany({
      where: { businessId, id: { in: ids } },
      select: {
        id: true,
        status: true,
        orderNumber: true,
        invoiceNumber: true,
        items: true,
        balanceDue: true,
        paymentStatus: true,
        currency: true,
      },
    });
  }

  private async ticketCustomers(
    businessId: string,
    ids: string[],
  ): Promise<CustomerLite[]> {
    if (!ids.length) return [];
    return this.prisma.customer.findMany({
      where: { businessId, id: { in: ids } },
      select: { id: true, name: true, phoneLast4: true },
    });
  }

  private async ticketTailors(
    businessId: string,
    ids: string[],
  ): Promise<{ userId: string; user: { name: string } | null }[]> {
    if (!ids.length) return [];
    return this.prisma.businessUser.findMany({
      where: { businessId, userId: { in: ids } },
      select: { userId: true, user: { select: { name: true } } },
    });
  }

  /** Units returned per order line (charge lines), this business only. */
  private async returnedQty(
    businessId: string,
    lineIds: string[],
  ): Promise<Map<string, number>> {
    if (lineIds.length === 0) return new Map();
    const rows = await this.prisma.salesReturnLine.groupBy({
      by: ['orderLineId'],
      where: { businessId, orderLineId: { in: [...new Set(lineIds)] } },
      _sum: { quantity: true },
    });
    return new Map(rows.map((r) => [r.orderLineId, r._sum.quantity ?? 0]));
  }

  // ── Checks shared by create and update ───────────────────────────────

  /** An active member of this business, or a 422. */
  private async assertTailor(
    businessId: string,
    userId: string | null,
  ): Promise<void> {
    if (!userId) return;
    const member = await this.prisma.businessUser.findFirst({
      where: { businessId, userId, status: 'active' },
      select: { id: true },
    });
    if (!member) {
      throw alterationInvalid(
        'tailorUserId',
        'That tailor isn’t an active member of your team.',
      );
    }
  }

  /** An active customer of this business (a merged one → its survivor). */
  private async resolveCustomer(
    businessId: string,
    customerId: string | null | undefined,
  ): Promise<string | null> {
    if (!customerId) return null;
    let id = customerId;
    for (let hop = 0; hop < 8; hop++) {
      const step = customerHop(
        await this.prisma.customer.findFirst({
          where: { id, businessId },
          select: {
            id: true,
            status: true,
            mergedIntoId: true,
            erasedAt: true,
          },
        }),
      );
      if ('id' in step) return step.id;
      id = step.next;
    }
    return null;
  }

  /** The catalog items with these ids (live, unarchived), by id. */
  private async catalogItems(
    businessId: string,
    ids: string[],
  ): Promise<Map<string, CatalogItemLite>> {
    const menu = await this.menu.getPricingMenu(businessId, ids);
    const items = (menu.items ?? []) as unknown as CatalogItemLite[];
    return new Map(items.map((i) => [i.id, i]));
  }

  /** One catalog item by id (undefined when not live). */
  private async catalogItem(
    businessId: string,
    id: string,
  ): Promise<CatalogItemLite | undefined> {
    return (await this.catalogItems(businessId, [id])).get(id);
  }

  // ── Writes ───────────────────────────────────────────────────────────

  /**
   * Take a garment in. The garment is a live line of a live order of this
   * business; the charge (optional) is a catalog service line, on the same
   * bill (`line`) or on a new unpaid bill (`separate`). The ticket number
   * comes from a per-business advisory lock in the ticket's transaction.
   */
  async create(
    businessId: string,
    actor: AlterationActor,
    dto: CreateAlterationDto,
  ): Promise<AlterationTicketDto> {
    // A retry of a create that went through returns its ticket (and so its
    // one charge bill), whatever changed since.
    const replay = await this.byKey(businessId, dto.idempotencyKey);
    if (replay) return replay;
    const { order, garment } = await this.garmentLine(businessId, dto);
    const fields = ticketFields(dto);
    const today = await this.today(businessId);
    const dueDate = checkDueDate(dto.dueDate, today);
    await this.assertTailor(businessId, fields.tailor.tailorUserId);
    const customerId = await this.ticketCustomer(
      businessId,
      dto,
      order.customerId,
    );
    // The charge: checked before anything is written.
    const charge = await this.checkCharge(businessId, dto, order, garment.id);
    if (charge?.mode === 'separate' && charge.menuItem) {
      Object.assign(
        charge,
        await this.openChargeBill(businessId, actor, {
          idempotencyKey: dto.idempotencyKey,
          customerId,
          item: charge.menuItem,
        }),
      );
    }
    const t: NewTicket = {
      dto,
      orderId: order.id,
      garment,
      customerId,
      fields,
      dueDate,
      charge,
    };
    let row: Ticket;
    try {
      row = await this.insertTicket(businessId, actor, t);
    } catch (err) {
      return this.afterFailedInsert(businessId, actor, t, err);
    }
    const [ticket] = await this.present(businessId, [row], today, {
      detail: true,
    });
    return ticket;
  }

  /** The live sale of this business and the live garment line on it. */
  private async garmentLine(businessId: string, dto: CreateAlterationDto) {
    const order: SaleLite | null = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
      select: {
        id: true,
        status: true,
        items: true,
        customerId: true,
      },
    });
    if (!order || isClosedSale(order.status)) {
      throw alterationLineInvalid(
        'orderId',
        'Alterations go on a live sale of this shop. Open the bill again and retry.',
      );
    }
    const garment = liveLine(order.items, dto.orderItemId);
    if (!garment) {
      throw alterationLineInvalid(
        'orderItemId',
        'That item isn’t on the bill any more.',
      );
    }
    return { order, garment };
  }

  /** The ticket's customer (the request's, else the sale's), checked. */
  private async ticketCustomer(
    businessId: string,
    dto: CreateAlterationDto,
    saleCustomerId: string | null,
  ): Promise<string | null> {
    const customerId = await this.resolveCustomer(
      businessId,
      dto.customerId ?? saleCustomerId,
    );
    if (dto.customerId && !customerId) {
      throw alterationInvalid('customerId', 'That customer was not found.');
    }
    if (dto.notifyCustomer === true && !customerId) {
      throw alterationInvalid(
        'notifyCustomer',
        'Add the customer to the bill to tell them when it’s ready.',
      );
    }
    return customerId;
  }

  private async checkCharge(
    businessId: string,
    dto: CreateAlterationDto,
    order: SaleLite,
    garmentId: string,
  ): Promise<TicketCharge | null> {
    if (dto.charge?.mode === 'line') {
      return this.checkLineCharge(businessId, dto.charge, order, garmentId);
    }
    if (dto.charge?.mode === 'separate') {
      return this.checkSeparateCharge(businessId, dto.charge);
    }
    return null;
  }

  /** A live catalog service line of the same bill, paying for no other ticket. */
  private async checkLineCharge(
    businessId: string,
    input: AlterationChargeInputDto,
    order: SaleLite,
    garmentId: string,
  ): Promise<TicketCharge> {
    const lineId = input.orderItemId ?? '';
    const menuItemId = chargeLineMenuItemId(order.items, lineId, garmentId);
    const item = await this.catalogItem(businessId, menuItemId);
    if (!serviceItem(item)) {
      throw alterationChargeInvalid(
        'charge.orderItemId',
        'That line isn’t an alteration service (SAC 9987/9988 in the catalog).',
      );
    }
    await this.assertLineFree(businessId, order.id, lineId);
    return { mode: 'line', orderId: order.id, orderItemId: lineId };
  }

  /** The service line pays for no other (uncancelled) ticket. */
  private async assertLineFree(
    businessId: string,
    orderId: string,
    lineId: string,
  ): Promise<void> {
    const taken = await this.prisma.alterationTicket.findFirst({
      where: {
        businessId,
        chargeOrderId: orderId,
        chargeItemId: lineId,
        status: { not: 'cancelled' },
      },
      select: { id: true },
    });
    if (taken) throw lineTaken();
  }

  /** An available catalog alteration service, billed on its own bill. */
  private async checkSeparateCharge(
    businessId: string,
    input: AlterationChargeInputDto,
  ): Promise<TicketCharge> {
    const item = await this.catalogItem(businessId, input.menuItemId ?? '');
    if (!billableChargeItem(item)) {
      throw alterationChargeInvalid(
        'charge.menuItemId',
        'Pick an available alteration service from the catalog.',
      );
    }
    return { mode: 'separate', menuItem: item };
  }

  /**
   * A separate charge is its own bill, priced by the server from the
   * catalog (never an amount from here), unpaid until the normal payment
   * flow settles it. Opened before the ticket: if the ticket then fails,
   * the empty bill is cancelled again.
   *
   * A retry of this create gets the same bill back (keyed). If an earlier
   * attempt's ticket failed and its bill was cancelled again, the next key
   * in the chain opens a fresh one: deterministic, so retries of this
   * attempt still share one bill.
   */
  private async openChargeBill(
    businessId: string,
    actor: AlterationActor,
    req: ChargeBillRequest,
  ): Promise<{ orderId: string; orderItemId: string }> {
    let bill: ChargeBill | null = null;
    for (let n = 0; n < 5 && needsBill(bill); n++) {
      bill = await this.createChargeOrder(businessId, actor, req, n);
    }
    if (!bill || needsBill(bill)) {
      throw alterationChargeInvalid(
        'charge.menuItemId',
        'The charge bill could not be opened. Try again with a new ticket.',
      );
    }
    return { orderId: bill.id, orderItemId: firstLineId(bill) };
  }

  /** Attempt `n` of the charge bill: one catalog line, keyed, server-priced. */
  private async createChargeOrder(
    businessId: string,
    actor: AlterationActor,
    req: ChargeBillRequest,
    n: number,
  ): Promise<ChargeBill> {
    const { item, customerId } = req;
    const created = (await this.orders.createOrder(
      businessId,
      actor.userId,
      actor.name,
      {
        orderType: 'counter',
        idempotencyKey: chargeBillKey(req.idempotencyKey, n),
        ...(customerId && { customerId }),
        items: [
          {
            menuItemId: item.id,
            name: item.name ?? '',
            quantity: 1,
            basePrice: Number(item.price),
          },
        ],
      },
      {
        actorRole: actor.role ?? undefined,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    )) as { order: ChargeBill };
    return created.order;
  }

  /** The ticket row: number under the lock, insert and audit, in one transaction. */
  private insertTicket(
    businessId: string,
    actor: AlterationActor,
    t: NewTicket,
  ): Promise<Ticket> {
    return this.prisma.$transaction(async (tx) => {
      const ticketNumber = await this.nextNumber(tx, businessId);
      const created = await tx.alterationTicket.create({
        data: ticketCreateData(businessId, ticketNumber, actor.userId, t),
      });
      await this.auditTicket(businessId, actor, {
        action: 'alteration.created',
        id: created.id,
        details: createdAuditDetails(ticketNumber, t),
      });
      return created;
    });
  }

  /**
   * The insert failed. The same key won a race: that request's ticket (and
   * the shared, keyed bill) is the answer; nothing to undo. Else the new
   * separate bill is cancelled again and the error answered.
   */
  private async afterFailedInsert(
    businessId: string,
    actor: AlterationActor,
    t: NewTicket,
    err: unknown,
  ): Promise<AlterationTicketDto> {
    const raced = await this.byKey(businessId, t.dto.idempotencyKey);
    if (raced) return raced;
    const charge = t.charge;
    if (charge?.mode === 'separate' && charge.orderId) {
      await this.cancelChargeBill(businessId, actor, charge.orderId);
    }
    if (isUniqueViolation(err)) throw lineTaken();
    throw err;
  }

  /** The ticket a create with this key made, presented; null when none. */
  private async byKey(
    businessId: string,
    key: string | undefined,
  ): Promise<AlterationTicketDto | null> {
    if (!key) return null;
    const row = await this.prisma.alterationTicket.findFirst({
      where: { businessId, idempotencyKey: key },
    });
    if (!row) return null;
    const [ticket] = await this.present(
      businessId,
      [row],
      await this.today(businessId),
      { detail: true },
    );
    return ticket;
  }

  /** The business's next ticket number, under a per-business advisory lock. */
  private async nextNumber(tx: Tx, businessId: string): Promise<number> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`alteration:${businessId}`}))`;
    const [row] = await tx.$queryRaw<{ next: number }[]>`
      SELECT coalesce(max("ticket_number"), 0)::int + 1 AS next
      FROM "alteration_tickets" WHERE "business_id" = ${businessId}`;
    return Number(row?.next ?? 1);
  }

  /** Cancel an untouched separate charge bill (best effort; logged). */
  private async cancelChargeBill(
    businessId: string,
    actor: AlterationActor,
    orderId: string,
  ): Promise<boolean> {
    try {
      // A failed or cancelled attempt doesn't count; anything else (taken,
      // pending at a gateway, refunded) keeps the bill.
      const paid = await this.prisma.payment.count({
        where: {
          businessId,
          orderId,
          status: { notIn: ['failed', 'cancelled'] },
        },
      });
      if (paid > 0) return false;
      await this.orders.updateOrderStatus(
        businessId,
        orderId,
        actor.userId,
        { status: 'cancelled', reason: 'Alteration ticket cancelled' },
        { role: actor.role, userId: actor.userId, name: actor.name },
      );
      return true;
    } catch (err) {
      this.logger.warn(
        `Alteration charge bill not cancelled: ${(err as Error).name}`,
      );
      return false;
    }
  }

  /** One conditional update that must hit exactly the one ticket, else a conflict. */
  private async writeOne(tx: Tx, w: GuardedWrite): Promise<void> {
    const res = await tx.alterationTicket.updateMany({
      where: w.where,
      data: w.data,
    });
    if (res.count !== 1) throw w.conflict();
  }

  private async auditTicket(
    businessId: string,
    actor: AlterationActor,
    entry: TicketAudit,
  ): Promise<void> {
    await this.audit.create(
      businessId,
      actor.userId,
      entry.action,
      'alteration_ticket',
      entry.id,
      entry.details,
      actor.context,
    );
  }

  /** Change an open ticket's details (not its status or its charge). */
  async update(
    businessId: string,
    actor: AlterationActor,
    id: string,
    dto: UpdateAlterationDto,
  ): Promise<AlterationTicketDto> {
    const row = await this.owned(businessId, id);
    if (!isOpenAlteration(row.status)) {
      throw statusInvalid(
        row.status,
        row.status,
        'A collected or cancelled ticket can’t be changed.',
      );
    }
    const today = await this.today(businessId);
    const edit = emptyEdit();
    editDetails(edit, row, dto);
    await this.editTailor(businessId, edit, dto);
    editSchedule(edit, row, dto, today);
    if (edit.changed.length) await this.saveEdit(businessId, actor, row, edit);
    return this.get(businessId, id);
  }

  /** A team member or an outside name (checked against the team). */
  private async editTailor(
    businessId: string,
    edit: TicketEdit,
    dto: UpdateAlterationDto,
  ): Promise<void> {
    if (dto.tailorUserId === undefined && dto.tailorName === undefined) return;
    const tailor = normalizeTailor(dto.tailorUserId, dto.tailorName);
    await this.assertTailor(businessId, tailor.tailorUserId);
    edit.data.tailorUserId = tailor.tailorUserId;
    edit.data.tailorName = tailor.tailorName;
    edit.changed.push('tailor');
  }

  private saveEdit(
    businessId: string,
    actor: AlterationActor,
    row: Ticket,
    edit: TicketEdit,
  ): Promise<void> {
    return this.prisma.$transaction(async (tx) => {
      await this.writeOne(tx, {
        where: {
          id: row.id,
          businessId,
          status: { in: [...ALTERATION_OPEN_STATUSES] },
        },
        data: edit.data,
        conflict: () =>
          statusInvalid(
            row.status,
            row.status,
            'This ticket changed meanwhile. Reload and try again.',
          ),
      });
      await this.auditTicket(businessId, actor, {
        action: 'alteration.updated',
        id: row.id,
        details: { ticketNumber: row.ticketNumber, changed: edit.changed },
      });
    });
  }

  /**
   * Move a ticket on the board (received ⇄ in progress ⇄ ready). The first
   * move to `ready` tells the customer, after the move commits.
   */
  async move(
    businessId: string,
    actor: AlterationActor,
    id: string,
    to: AlterationStatus,
  ): Promise<AlterationTicketDto> {
    const row = await this.owned(businessId, id);
    if (row.status === to) return this.get(businessId, id);
    if (!canMoveAlteration(row.status, to)) {
      throw statusInvalid(
        row.status,
        to,
        CLOSED_TICKET.includes(row.status)
          ? 'This ticket is closed.'
          : 'Use Collect to hand the garment back.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await this.writeOne(tx, {
        where: { id, businessId, status: row.status },
        data: {
          status: to,
          readyAt: to === 'ready' ? new Date() : null,
        },
        conflict: () => statusInvalid(row.status, to, MOVED_MEANWHILE),
      });
      await this.auditTicket(businessId, actor, {
        action: 'alteration.moved',
        id,
        details: { ticketNumber: row.ticketNumber, from: row.status, to },
      });
    });
    if (to === 'ready') await this.afterReady(businessId, row);
    return this.get(businessId, id);
  }

  /**
   * Outside the transaction (an SMS queue add or a mail send never holds a
   * pool connection); never throws. Only the first time it is ready.
   */
  private async afterReady(businessId: string, row: Ticket): Promise<void> {
    if (row.notifiedAt) return;
    if (row.notifyCustomer) {
      await this.notifier.notifyReady(businessId, row.id);
      return;
    }
    await this.prisma.alterationTicket.updateMany({
      where: { id: row.id, businessId },
      data: { notifyResult: 'declined' },
    });
  }

  /**
   * Hand the garment back. Only a ready ticket. With a charge: refused while
   * its bill still has money due (take that payment first, the normal flow,
   * `ALTERATION_BALANCE_DUE`), and refused when the charge no longer stands
   * (its line cancelled or returned, its bill cancelled or refunded:
   * `ALTERATION_CHARGE_VOID`) unless a manager waives it (audited).
   */
  async collect(
    businessId: string,
    actor: AlterationActor,
    id: string,
    opts: { waiveCharge?: boolean } = {},
  ): Promise<AlterationTicketDto> {
    const row = await this.owned(businessId, id);
    if (row.status !== 'ready') {
      throw statusInvalid(
        row.status,
        'collected',
        row.status === 'collected'
          ? 'This garment was already collected.'
          : 'Only a ready alteration can be collected. Move it to Ready first.',
      );
    }
    const waived = await this.chargeWaived(businessId, actor, row, opts);
    await this.prisma.$transaction(async (tx) => {
      await this.writeOne(tx, {
        where: { id, businessId, status: 'ready' },
        data: {
          status: 'collected',
          collectedAt: new Date(),
          collectedBy: actor.userId,
        },
        conflict: () => statusInvalid(row.status, 'collected', MOVED_MEANWHILE),
      });
      if (waived) {
        await this.auditTicket(businessId, actor, {
          action: 'alteration.charge_waived',
          id,
          details: chargeDetails(row),
        });
      }
      await this.auditTicket(businessId, actor, {
        action: 'alteration.collected',
        id,
        details: chargeDetails(row),
      });
    });
    return this.get(businessId, id);
  }

  /**
   * Whether the charge is waived: false without a charge or when it stands;
   * a 409 while money is due, or when it is void and no manager waives it.
   */
  private async chargeWaived(
    businessId: string,
    actor: AlterationActor,
    row: Ticket,
    opts: { waiveCharge?: boolean },
  ): Promise<boolean> {
    if (!row.chargeOrderId || !row.chargeItemId) return false;
    const { bill, state } = await this.chargeStanding(
      businessId,
      row.chargeOrderId,
      row.chargeItemId,
    );
    return waiverFor({
      state,
      bill,
      chargeOrderId: row.chargeOrderId,
      mayWaive: Boolean(opts.waiveCharge) && isManager(actor),
    });
  }

  /** The charge bill and whether the charge still stands (paid / due / void). */
  private async chargeStanding(
    businessId: string,
    chargeOrderId: string,
    chargeItemId: string,
  ) {
    const bill = await this.prisma.order.findFirst({
      where: { id: chargeOrderId, businessId },
      select: {
        id: true,
        status: true,
        paymentStatus: true,
        balanceDue: true,
        items: true,
      },
    });
    const returned = await this.returnedQty(businessId, [chargeItemId]);
    const state = alterationChargeState(
      bill,
      chargeItemId,
      returned.get(chargeItemId) ?? 0,
    );
    return { bill, state };
  }

  /**
   * Cancel an open ticket (MANAGER+). A separate charge bill nobody paid is
   * cancelled with it; one that can't be (paid, or refused) stays open and
   * is reported (`chargeBillLeftOpen`, audited) so it is settled from the
   * bill. A `line` charge stays on the sale (refund the line if owed); the
   * line can then pay for a new ticket.
   */
  async cancel(
    businessId: string,
    actor: AlterationActor,
    id: string,
    reason: string,
  ): Promise<{ ticket: AlterationTicketDto; chargeBillLeftOpen: boolean }> {
    const row = await this.owned(businessId, id);
    if (!isOpenAlteration(row.status)) {
      throw statusInvalid(
        row.status,
        'cancelled',
        'A collected or cancelled ticket can’t be cancelled.',
      );
    }
    const why = scrubContactDetails(reason.trim(), 300);
    if (!why) throw alterationInvalid('reason', 'Say why it is cancelled.');
    await this.prisma.$transaction(async (tx) => {
      await this.writeOne(tx, {
        where: { id, businessId, status: row.status },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: actor.userId,
          cancelReason: why,
        },
        conflict: () => statusInvalid(row.status, 'cancelled', MOVED_MEANWHILE),
      });
      await this.auditTicket(businessId, actor, {
        action: 'alteration.cancelled',
        id,
        details: chargeDetails(row),
      });
    });
    const chargeBillLeftOpen = await this.leftOpenChargeBill(
      businessId,
      actor,
      row,
    );
    return { ticket: await this.get(businessId, id), chargeBillLeftOpen };
  }

  /** A cancelled ticket's separate bill: cancelled, or reported left open (audited). */
  private async leftOpenChargeBill(
    businessId: string,
    actor: AlterationActor,
    row: Ticket,
  ): Promise<boolean> {
    if (row.chargeMode !== 'separate' || !row.chargeOrderId) return false;
    const done = await this.cancelChargeBill(
      businessId,
      actor,
      row.chargeOrderId,
    );
    if (done) return false;
    await this.auditTicket(businessId, actor, {
      action: 'alteration.charge_bill_left_open',
      id: row.id,
      details: chargeDetails(row),
    });
    return true;
  }
}
