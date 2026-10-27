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
  alterationDueBucket,
  canMoveAlteration,
  formatAlterationNumber,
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
  isChargeItem,
  liveLine,
  normalizeDescription,
  normalizeMeasurements,
  normalizeTailor,
  normalizeWork,
  parseSealedMeasurements,
  sealMeasurements,
  sealNotes,
} from 'src/lib/alterations';
import { openText } from 'src/lib/crypto';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import { AlterationNotifierService } from './alteration-notifier.service';
import type {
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

type Ticket = Prisma.AlterationTicketGetPayload<object>;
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

/** The catalog fields a charge reads (from the pricing menu). */
interface CatalogItemLite {
  id: string;
  name?: string | null;
  price?: number | string | null;
  taxCode?: string | null;
  isAvailable?: boolean | null;
}

const MANAGER_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

interface OrderLite {
  id: string;
  status: string;
  orderNumber: string;
  invoiceNumber: string | null;
  items: unknown;
  balanceDue: Prisma.Decimal;
  paymentStatus: string;
  currency: string;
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
    const open = [...ALTERATION_OPEN_STATUSES] as string[];
    const scope: Prisma.AlterationTicketWhereInput = {
      businessId,
      ...(query.customerId && { customerId: query.customerId }),
      ...(query.orderId && {
        OR: [{ orderId: query.orderId }, { chargeOrderId: query.orderId }],
      }),
      ...(query.tailor === 'external'
        ? { tailorName: { not: null } }
        : query.tailor === 'none'
          ? { tailorUserId: null, tailorName: null }
          : query.tailor
            ? { tailorUserId: query.tailor }
            : {}),
    };
    // An order's or a customer's tickets: all of them. The board: the open
    // ones plus the recent collections.
    const board: Prisma.AlterationTicketWhereInput =
      query.orderId || query.customerId
        ? {}
        : {
            OR: [
              { status: { in: open } },
              { status: 'collected', collectedAt: { gte: since } },
            ],
          };
    const where: Prisma.AlterationTicketWhereInput = {
      AND: [
        scope,
        board,
        query.status ? { status: query.status } : {},
        query.due === 'today'
          ? { status: { in: open }, dueDate: todayDate }
          : query.due === 'overdue'
            ? { status: { in: open }, dueDate: { lt: todayDate } }
            : {},
      ],
    };
    const [rows, grouped, dueToday, overdue, tailors] = await Promise.all([
      this.prisma.alterationTicket.findMany({
        where,
        orderBy: [{ dueDate: 'asc' }, { ticketNumber: 'asc' }],
        take: query.limit ?? ALTERATION_LIMITS.pageMax,
      }),
      this.prisma.alterationTicket.groupBy({
        by: ['status'],
        where: { AND: [scope, board] },
        _count: { _all: true },
      }),
      this.prisma.alterationTicket.count({
        where: {
          AND: [scope, { status: { in: open }, dueDate: todayDate }],
        },
      }),
      this.prisma.alterationTicket.count({
        where: {
          AND: [scope, { status: { in: open }, dueDate: { lt: todayDate } }],
        },
      }),
      this.prisma.businessUser.findMany({
        where: { businessId, status: 'active' },
        select: { userId: true, user: { select: { name: true } } },
        orderBy: { joinedAt: 'asc' },
      }),
    ]);
    const counts = { received: 0, in_progress: 0, ready: 0, collected: 0 };
    for (const g of grouped) {
      if (g.status in counts)
        counts[g.status as keyof typeof counts] = g._count._all;
    }
    return {
      tickets: await this.present(businessId, rows, today, { detail: false }),
      counts,
      dueToday,
      overdue,
      today,
      tailors: tailors.map((t) => ({
        userId: t.userId,
        name: t.user?.name ?? '',
      })),
    };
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
    const orderIds = [
      ...new Set(
        rows.flatMap((r) =>
          r.chargeOrderId ? [r.orderId, r.chargeOrderId] : [r.orderId],
        ),
      ),
    ];
    const customerIds = [
      ...new Set(rows.map((r) => r.customerId).filter(Boolean)),
    ] as string[];
    const tailorIds = [
      ...new Set(rows.map((r) => r.tailorUserId).filter(Boolean)),
    ] as string[];
    const [orders, customers, users] = await Promise.all([
      this.prisma.order.findMany({
        where: { businessId, id: { in: orderIds } },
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
      }),
      customerIds.length
        ? this.prisma.customer.findMany({
            where: { businessId, id: { in: customerIds } },
            select: { id: true, name: true, phoneLast4: true },
          })
        : Promise.resolve(
            [] as { id: string; name: string; phoneLast4: string | null }[],
          ),
      tailorIds.length
        ? this.prisma.businessUser.findMany({
            where: { businessId, userId: { in: tailorIds } },
            select: { userId: true, user: { select: { name: true } } },
          })
        : Promise.resolve(
            [] as { userId: string; user: { name: string } | null }[],
          ),
    ]);
    const orderById = new Map<string, OrderLite>(orders.map((o) => [o.id, o]));
    const returned = await this.returnedQty(
      businessId,
      rows.flatMap((r) => (r.chargeItemId ? [r.chargeItemId] : [])),
    );
    const customerById = new Map(customers.map((c) => [c.id, c]));
    const tailorById = new Map(
      users.map((u) => [u.userId, u.user?.name ?? '']),
    );
    return rows.map((r) => {
      const order = orderById.get(r.orderId);
      const customer = r.customerId ? customerById.get(r.customerId) : null;
      const chargeOrder = r.chargeOrderId
        ? orderById.get(r.chargeOrderId)
        : undefined;
      const chargeLine =
        chargeOrder && r.chargeItemId
          ? liveLine(chargeOrder.items, r.chargeItemId)
          : null;
      const dueDate = r.dueDate.toISOString().slice(0, 10);
      const state = r.chargeItemId
        ? alterationChargeState(
            chargeOrder,
            r.chargeItemId,
            returned.get(r.chargeItemId) ?? 0,
          )
        : null;
      return {
        id: r.id,
        ticketNumber: r.ticketNumber,
        number: formatAlterationNumber(r.ticketNumber),
        status: r.status as AlterationStatus,
        orderId: r.orderId,
        orderNumber: order?.orderNumber ?? '',
        invoiceNumber: order?.invoiceNumber ?? null,
        orderItemId: r.orderItemId,
        itemName: r.itemName,
        customer: customer
          ? {
              id: customer.id,
              name: customer.name,
              phoneLast4: customer.phoneLast4 ?? null,
            }
          : null,
        work: r.work,
        description: r.description,
        measurements: opts.detail
          ? parseSealedMeasurements(r.measurements)
          : [],
        notes: opts.detail ? openText(r.notes) : null,
        tailor: r.tailorUserId
          ? {
              userId: r.tailorUserId,
              name: tailorById.get(r.tailorUserId) ?? '',
              external: false,
            }
          : r.tailorName
            ? { userId: null, name: r.tailorName, external: true }
            : null,
        dueDate,
        dueBucket: isOpenAlteration(r.status)
          ? alterationDueBucket(dueDate, today)
          : null,
        charge:
          r.chargeMode && chargeOrder && r.chargeItemId
            ? {
                mode: r.chargeMode as 'line' | 'separate',
                orderId: chargeOrder.id,
                orderNumber: chargeOrder.orderNumber,
                orderItemId: r.chargeItemId,
                itemName: chargeLine?.name ?? '',
                lineAmount: roundMoney(Number(chargeLine?.totalPrice) || 0),
                balanceDue: roundMoney(Number(chargeOrder.balanceDue) || 0),
                paid: state === 'paid',
                state: state ?? 'void',
                currency: chargeOrder.currency,
              }
            : null,
        notifyCustomer: r.notifyCustomer,
        locale: r.locale,
        readyAt: r.readyAt,
        notifiedAt: r.notifiedAt,
        notifyResult: r.notifyResult,
        collectedAt: r.collectedAt,
        cancelledAt: r.cancelledAt,
        cancelReason: r.cancelReason,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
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
      const row = await this.prisma.customer.findFirst({
        where: { id, businessId },
        select: { id: true, status: true, mergedIntoId: true, erasedAt: true },
      });
      if (!row || row.erasedAt || row.status === 'erased') return null;
      if (row.status === 'merged' && row.mergedIntoId) {
        id = row.mergedIntoId;
        continue;
      }
      return row.id;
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
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId, deletedAt: null },
      select: {
        id: true,
        status: true,
        items: true,
        customerId: true,
      },
    });
    if (
      !order ||
      (CLOSED_ORDER_STATUSES as readonly string[]).includes(order.status)
    ) {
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

    const work = normalizeWork(dto.work);
    const description = normalizeDescription(work, dto.description);
    const measurements = normalizeMeasurements(dto.measurements);
    const notes = sealNotes(dto.notes);
    const tailor = normalizeTailor(dto.tailorUserId, dto.tailorName);
    const today = await this.today(businessId);
    const dueDate = checkDueDate(dto.dueDate, today);
    await this.assertTailor(businessId, tailor.tailorUserId);

    const customerId = await this.resolveCustomer(
      businessId,
      dto.customerId ?? order.customerId,
    );
    if (dto.customerId && !customerId) {
      throw alterationInvalid('customerId', 'That customer was not found.');
    }
    const notify = dto.notifyCustomer === true;
    if (notify && !customerId) {
      throw alterationInvalid(
        'notifyCustomer',
        'Add the customer to the bill to tell them when it’s ready.',
      );
    }

    // The charge: checked before anything is written.
    let charge: {
      mode: 'line' | 'separate';
      orderId?: string;
      orderItemId?: string;
      menuItem?: CatalogItemLite;
    } | null = null;
    if (dto.charge?.mode === 'line') {
      const lineId = dto.charge.orderItemId ?? '';
      const line = liveLine(order.items, lineId);
      if (!line || lineId === garment.id) {
        throw alterationChargeInvalid(
          'charge.orderItemId',
          'Pick the alteration service line on this bill.',
        );
      }
      const menuItemId =
        typeof line.menuItemId === 'string' ? line.menuItemId : '';
      const item = (await this.catalogItems(businessId, [menuItemId])).get(
        menuItemId,
      );
      if (!item || !isChargeItem(item)) {
        throw alterationChargeInvalid(
          'charge.orderItemId',
          'That line isn’t an alteration service (SAC 9987/9988 in the catalog).',
        );
      }
      const taken = await this.prisma.alterationTicket.findFirst({
        where: {
          businessId,
          chargeOrderId: order.id,
          chargeItemId: lineId,
          status: { not: 'cancelled' },
        },
        select: { id: true },
      });
      if (taken) {
        throw alterationChargeInvalid(
          'charge.orderItemId',
          'That service line already pays for another ticket.',
        );
      }
      charge = { mode: 'line', orderId: order.id, orderItemId: lineId };
    } else if (dto.charge?.mode === 'separate') {
      const menuItemId = dto.charge.menuItemId ?? '';
      const item = (await this.catalogItems(businessId, [menuItemId])).get(
        menuItemId,
      );
      if (!item || item.isAvailable === false || !isChargeItem(item)) {
        throw alterationChargeInvalid(
          'charge.menuItemId',
          'Pick an available alteration service from the catalog.',
        );
      }
      charge = { mode: 'separate', menuItem: item };
    }

    // A separate charge is its own bill, priced by the server from the
    // catalog (never an amount from here), unpaid until the normal payment
    // flow settles it. Opened before the ticket: if the ticket then fails,
    // the empty bill is cancelled again.
    if (charge?.mode === 'separate' && charge.menuItem) {
      const item = charge.menuItem;
      // A retry of this create gets the same bill back (keyed). If an earlier
      // attempt's ticket failed and its bill was cancelled again, the next
      // key in the chain opens a fresh one: deterministic, so retries of
      // this attempt still share one bill.
      let bill: { id: string; status?: string; items: unknown } | null = null;
      for (let n = 0; n < 5 && (!bill || bill.status === 'cancelled'); n++) {
        const created = (await this.orders.createOrder(
          businessId,
          actor.userId,
          actor.name,
          {
            orderType: 'counter',
            idempotencyKey:
              n === 0
                ? `alteration:${dto.idempotencyKey}`
                : `alteration:${dto.idempotencyKey}:${n}`,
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
        )) as { order: { id: string; status?: string; items: unknown } };
        bill = created.order;
      }
      if (!bill || bill.status === 'cancelled') {
        throw alterationChargeInvalid(
          'charge.menuItemId',
          'The charge bill could not be opened. Try again with a new ticket.',
        );
      }
      const line = Array.isArray(bill.items)
        ? (bill.items as { id?: unknown }[])[0]
        : undefined;
      charge.orderId = bill.id;
      charge.orderItemId = typeof line?.id === 'string' ? line.id : '';
    }

    let row: Ticket;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const ticketNumber = await this.nextNumber(tx, businessId);
        const created = await tx.alterationTicket.create({
          data: {
            businessId,
            ticketNumber,
            orderId: order.id,
            orderItemId: garment.id,
            itemName: garment.name.slice(0, 200),
            customerId,
            work,
            description,
            measurements: sealMeasurements(measurements),
            notes,
            tailorUserId: tailor.tailorUserId,
            tailorName: tailor.tailorName,
            dueDate: new Date(`${dueDate}T00:00:00Z`),
            status: 'received',
            chargeMode: charge?.mode ?? null,
            chargeOrderId: charge?.orderId ?? null,
            chargeItemId: charge?.orderItemId ?? null,
            notifyCustomer: notify,
            locale: dto.locale ?? null,
            idempotencyKey: dto.idempotencyKey,
            createdBy: actor.userId,
          },
        });
        await this.audit.create(
          businessId,
          actor.userId,
          'alteration.created',
          'alteration_ticket',
          created.id,
          {
            ticketNumber,
            orderId: order.id,
            orderItemId: garment.id,
            customerId,
            chargeMode: charge?.mode ?? null,
            chargeOrderId: charge?.orderId ?? null,
            dueDate,
          },
          actor.context,
        );
        return created;
      });
    } catch (err) {
      // The same key won a race: that request's ticket (and the shared,
      // keyed bill) is the answer; nothing to undo.
      const raced = await this.byKey(businessId, dto.idempotencyKey);
      if (raced) return raced;
      if (charge?.mode === 'separate' && charge.orderId) {
        await this.cancelChargeBill(businessId, actor, charge.orderId);
      }
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw alterationChargeInvalid(
          'charge.orderItemId',
          'That service line already pays for another ticket.',
        );
      }
      throw err;
    }
    const [ticket] = await this.present(businessId, [row], today, {
      detail: true,
    });
    return ticket;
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
    const data: Prisma.AlterationTicketUpdateManyMutationInput = {};
    const changed: string[] = [];
    const work = dto.work ? normalizeWork(dto.work) : row.work;
    if (dto.work) {
      data.work = work;
      changed.push('work');
    }
    if (dto.work || dto.description !== undefined) {
      data.description = normalizeDescription(
        work,
        dto.description !== undefined ? dto.description : row.description,
      );
      if (dto.description !== undefined) changed.push('description');
    }
    if (dto.measurements) {
      data.measurements = sealMeasurements(
        normalizeMeasurements(dto.measurements),
      );
      changed.push('measurements');
    }
    if (dto.notes !== undefined) {
      data.notes = sealNotes(dto.notes);
      changed.push('notes');
    }
    if (dto.tailorUserId !== undefined || dto.tailorName !== undefined) {
      const tailor = normalizeTailor(dto.tailorUserId, dto.tailorName);
      await this.assertTailor(businessId, tailor.tailorUserId);
      data.tailorUserId = tailor.tailorUserId;
      data.tailorName = tailor.tailorName;
      changed.push('tailor');
    }
    if (dto.dueDate !== undefined) {
      const current = row.dueDate.toISOString().slice(0, 10);
      data.dueDate = new Date(
        `${checkDueDate(dto.dueDate, today, { allowPast: dto.dueDate === current })}T00:00:00Z`,
      );
      changed.push('dueDate');
    }
    if (dto.notifyCustomer !== undefined) {
      if (dto.notifyCustomer && !row.customerId) {
        throw alterationInvalid(
          'notifyCustomer',
          'This ticket has no customer to tell.',
        );
      }
      data.notifyCustomer = dto.notifyCustomer;
      changed.push('notifyCustomer');
    }
    if (dto.locale !== undefined) {
      data.locale = dto.locale;
      changed.push('locale');
    }
    if (changed.length) {
      await this.prisma.$transaction(async (tx) => {
        const res = await tx.alterationTicket.updateMany({
          where: {
            id,
            businessId,
            status: { in: [...ALTERATION_OPEN_STATUSES] },
          },
          data,
        });
        if (res.count !== 1) {
          throw statusInvalid(
            row.status,
            row.status,
            'This ticket changed meanwhile. Reload and try again.',
          );
        }
        await this.audit.create(
          businessId,
          actor.userId,
          'alteration.updated',
          'alteration_ticket',
          id,
          { ticketNumber: row.ticketNumber, changed },
          actor.context,
        );
      });
    }
    return this.get(businessId, id);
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
        row.status === 'collected' || row.status === 'cancelled'
          ? 'This ticket is closed.'
          : 'Use Collect to hand the garment back.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.alterationTicket.updateMany({
        where: { id, businessId, status: row.status },
        data: {
          status: to,
          readyAt: to === 'ready' ? new Date() : null,
        },
      });
      if (res.count !== 1) {
        throw statusInvalid(
          row.status,
          to,
          'This ticket moved meanwhile. Reload and try again.',
        );
      }
      await this.audit.create(
        businessId,
        actor.userId,
        'alteration.moved',
        'alteration_ticket',
        id,
        { ticketNumber: row.ticketNumber, from: row.status, to },
        actor.context,
      );
    });
    // Outside the transaction (an SMS queue add or a mail send never holds
    // a pool connection); never throws. Only the first time it is ready.
    if (to === 'ready' && row.notifyCustomer && !row.notifiedAt) {
      await this.notifier.notifyReady(businessId, id);
    } else if (to === 'ready' && !row.notifyCustomer && !row.notifiedAt) {
      await this.prisma.alterationTicket.updateMany({
        where: { id, businessId },
        data: { notifyResult: 'declined' },
      });
    }
    return this.get(businessId, id);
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
    let waived = false;
    if (row.chargeOrderId && row.chargeItemId) {
      const bill = await this.prisma.order.findFirst({
        where: { id: row.chargeOrderId, businessId },
        select: {
          id: true,
          status: true,
          paymentStatus: true,
          balanceDue: true,
          items: true,
        },
      });
      const returned = await this.returnedQty(businessId, [row.chargeItemId]);
      const state = alterationChargeState(
        bill,
        row.chargeItemId,
        returned.get(row.chargeItemId) ?? 0,
      );
      if (state === 'due' && bill) {
        throw new ConflictException({
          code: 'ALTERATION_BALANCE_DUE',
          message:
            'The alteration charge is still unpaid. Take the payment on its bill, then collect.',
          details: {
            orderId: bill.id,
            balanceDue: roundMoney(Number(bill.balanceDue)),
          },
        });
      }
      if (state === 'void') {
        if (!opts.waiveCharge || !MANAGER_ROLES.includes(actor.role ?? '')) {
          throw new ConflictException({
            code: 'ALTERATION_CHARGE_VOID',
            message:
              'The alteration charge was cancelled or refunded. A manager can hand the garment back without it.',
            details: { orderId: row.chargeOrderId },
          });
        }
        waived = true;
      }
    }
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.alterationTicket.updateMany({
        where: { id, businessId, status: 'ready' },
        data: {
          status: 'collected',
          collectedAt: new Date(),
          collectedBy: actor.userId,
        },
      });
      if (res.count !== 1) {
        throw statusInvalid(
          row.status,
          'collected',
          'This ticket moved meanwhile. Reload and try again.',
        );
      }
      if (waived) {
        await this.audit.create(
          businessId,
          actor.userId,
          'alteration.charge_waived',
          'alteration_ticket',
          id,
          { ticketNumber: row.ticketNumber, chargeOrderId: row.chargeOrderId },
          actor.context,
        );
      }
      await this.audit.create(
        businessId,
        actor.userId,
        'alteration.collected',
        'alteration_ticket',
        id,
        { ticketNumber: row.ticketNumber, chargeOrderId: row.chargeOrderId },
        actor.context,
      );
    });
    return this.get(businessId, id);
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
      const res = await tx.alterationTicket.updateMany({
        where: { id, businessId, status: row.status },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledBy: actor.userId,
          cancelReason: why,
        },
      });
      if (res.count !== 1) {
        throw statusInvalid(
          row.status,
          'cancelled',
          'This ticket moved meanwhile. Reload and try again.',
        );
      }
      await this.audit.create(
        businessId,
        actor.userId,
        'alteration.cancelled',
        'alteration_ticket',
        id,
        { ticketNumber: row.ticketNumber, chargeOrderId: row.chargeOrderId },
        actor.context,
      );
    });
    let chargeBillLeftOpen = false;
    if (row.chargeMode === 'separate' && row.chargeOrderId) {
      const done = await this.cancelChargeBill(
        businessId,
        actor,
        row.chargeOrderId,
      );
      if (!done) {
        chargeBillLeftOpen = true;
        await this.audit.create(
          businessId,
          actor.userId,
          'alteration.charge_bill_left_open',
          'alteration_ticket',
          id,
          { ticketNumber: row.ticketNumber, chargeOrderId: row.chargeOrderId },
          actor.context,
        );
      }
    }
    return { ticket: await this.get(businessId, id), chargeBillLeftOpen };
  }
}
