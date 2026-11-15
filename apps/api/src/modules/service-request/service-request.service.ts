import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitServiceRequestCreated } from 'src/lib/events/push.events';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { ServiceRequest, Table } from '@prisma/client';
import {
  SERVICE_REQUEST_LIMITS,
  SERVICE_REQUEST_LIVE_STATUSES,
  SERVICE_REQUEST_SOCKET_EVENTS,
  SERVICE_REQUEST_STATUSES,
  type ServiceRequestSocketPayload,
  type ServiceRequestStatus,
  type ServiceRequestType,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { OrderGateway } from 'src/modules/order';
import {
  assertBusinessPubliclyUsable,
  isUniqueViolation,
} from 'src/lib/common';
import { assertTableQrToken } from 'src/lib/tables';
import {
  QR_BLOCK_DAYS,
  QR_HOUR_MS,
  getQrCounterStore,
  qrAbuseHash,
  type QrDevice,
} from 'src/lib/qr-abuse';
import {
  assertNotBlockedOrPaused,
  assertTablePin,
  DEFAULT_ORDERING_SETTINGS,
  isTableSeated,
  tableNotSeated,
  type OrderingSettings,
} from 'src/modules/customer-order';
import type {
  CreateServiceRequestDto,
  GuestBillDto,
  GuestYourOrderDto,
  GuestServiceRequestDto,
  GuestServiceRequestsResponseDto,
  GuestTableAuthDto,
  StaffServiceRequestDto,
  StaffServiceRequestsResponseDto,
} from './dto';

/**
 * Call staff from the table QR (restroiq-gaps-brief §2, WC-01/02).
 *
 * Guests (public, no session) call a waiter, the bill or water from the table
 * QR page or a table-QR order's tracker. The gate is the same as a QR order's
 * (BE-OO-25..29): a valid table token, the device not blocked, the table not
 * paused, plus this feature's own mute; the seated gate and the table PIN
 * apply when the business turned them on for ordering. No name, no phone.
 *
 * Staff (STAFF+, never ACCOUNTANT) see every live call on the floor; the
 * first "On my way" owns it (a conditional update), "Done" resolves it.
 * Every change goes to the business room as `service:requested` /
 * `service:updated` after the write: table label, type, status and who
 * acknowledged, never money and never a guest identifier.
 */

const LIVE: string[] = [...SERVICE_REQUEST_LIVE_STATUSES];
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

const deviceCapKey = (businessId: string, deviceHash: string) =>
  `sr-dev:${businessId}:${deviceHash}`;
const tableCapKey = (businessId: string, tableId: string) =>
  `sr-tbl:${businessId}:${tableId}`;

type TableRow = Pick<
  Table,
  | 'id'
  | 'tableNumber'
  | 'displayName'
  | 'status'
  | 'qrToken'
  | 'qrPausedAt'
  | 'callsMutedUntil'
  | 'currentSession'
>;

const TABLE_SELECT = {
  id: true,
  tableNumber: true,
  displayName: true,
  status: true,
  qrToken: true,
  qrPausedAt: true,
  callsMutedUntil: true,
  currentSession: true,
} as const;

interface GuestContext {
  businessId: string;
  currency: string;
  ordering: OrderingSettings;
  enabled: boolean;
  table: TableRow;
  deviceHash: string;
  /** The order whose tracking token opened the route, when it was one. */
  viaOrderId: string | null;
}

/** Same body as a stale table QR: never says which part was wrong. */
function invalidTableQr(): ForbiddenException {
  return new ForbiddenException({
    code: 'TABLE_QR_INVALID',
    message:
      'This table QR code is no longer valid. Scan the code on the table again.',
  });
}

function requestNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'SERVICE_REQUEST_NOT_FOUND',
    message: 'That call isn’t open any more.',
  });
}

function requestClosed(status: string): ConflictException {
  return new ConflictException({
    code: 'SERVICE_REQUEST_CLOSED',
    message:
      status === 'cancelled'
        ? 'The guest cancelled this call.'
        : 'This call expired. Check on the table.',
  });
}

export function tableLabelOf(t: Pick<Table, 'displayName' | 'tableNumber'>) {
  return t.displayName?.trim() || t.tableNumber;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** `session.startedAt` of a seated table, as the per-visit key. */
function sessionKeyOf(session: unknown): string | null {
  const startedAt = (session as { startedAt?: unknown } | null)?.startedAt;
  return typeof startedAt === 'string' ? startedAt.slice(0, 64) : null;
}

/** `?status=` → statuses we know, default live. */
export function parseStatusFilter(raw?: string): ServiceRequestStatus[] {
  if (!raw) return [...SERVICE_REQUEST_LIVE_STATUSES];
  const known = new Set<string>(SERVICE_REQUEST_STATUSES);
  const picked = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is ServiceRequestStatus => known.has(s));
  if (picked.length === 0) {
    throw new BadRequestException(
      `status must be some of: ${SERVICE_REQUEST_STATUSES.join(', ')}`,
    );
  }
  return [...new Set(picked)];
}

@Injectable()
export class ServiceRequestService {
  private readonly logger = new Logger(ServiceRequestService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: OrderGateway,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  // ── Guest ────────────────────────────────────────────────────────────────

  /**
   * The business, its settings and the table the guest proved they are at.
   * A missing table, a stale token and a closed tracking token all answer
   * the same 403 `TABLE_QR_INVALID`.
   */
  private async guestContext(
    slug: string,
    auth: GuestTableAuthDto,
    device: QrDevice,
  ): Promise<GuestContext> {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        id: true,
        status: true,
        settings: true,
        currency: true,
        enabledFeatures: true,
      },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    const settings = (restaurant.settings ?? {}) as Record<string, unknown>;
    const ordering: OrderingSettings = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings.ordering as Partial<OrderingSettings> | undefined),
    };
    const features = restaurant.enabledFeatures;
    const enabled =
      Array.isArray(features) &&
      features.includes('qr-ordering') &&
      ordering.serviceRequestsEnabled !== false;

    let table: TableRow | null = null;
    let viaOrderId: string | null = null;
    if (auth.trackingToken) {
      const order = await this.prisma.order.findFirst({
        where: {
          trackingToken: auth.trackingToken,
          businessId: restaurant.id,
          orderSource: 'customer_qr',
          deletedAt: null,
          tableId: { not: null },
          status: { notIn: CLOSED_ORDER_STATUSES },
        },
        select: { id: true, tableId: true },
      });
      if (!order?.tableId) throw invalidTableQr();
      viaOrderId = order.id;
      table = await this.prisma.table.findFirst({
        where: { id: order.tableId, businessId: restaurant.id },
        select: TABLE_SELECT,
      });
    } else if (auth.table) {
      table = await this.prisma.table.findFirst({
        where: { businessId: restaurant.id, tableNumber: auth.table },
        select: TABLE_SELECT,
      });
      if (table) {
        try {
          assertTableQrToken(table.qrToken, auth.t);
        } catch {
          throw invalidTableQr();
        }
      }
    }
    if (!table) throw invalidTableQr();

    return {
      businessId: restaurant.id,
      currency: restaurant.currency || (settings.currency as string) || 'INR',
      ordering,
      enabled,
      table,
      deviceHash: qrAbuseHash('device', device.id),
      viaOrderId,
    };
  }

  private guestView(
    row: ServiceRequest,
    deviceHash: string,
  ): GuestServiceRequestDto {
    return {
      id: row.id,
      type: row.type as ServiceRequestType,
      status: row.status as ServiceRequestStatus,
      createdAt: row.createdAt.toISOString(),
      acknowledgedAt: iso(row.acknowledgedAt),
      mine: !!row.deviceHash && row.deviceHash === deviceHash,
    };
  }

  /** `GET public/order/:slug/service-requests`: this table's live calls. */
  async listForGuest(
    slug: string,
    auth: GuestTableAuthDto,
    device: QrDevice,
    now = new Date(),
  ): Promise<GuestServiceRequestsResponseDto> {
    const ctx = await this.guestContext(slug, auth, device);
    const base = {
      serverTime: now.toISOString(),
      pollMs: SERVICE_REQUEST_LIMITS.guestPollMs,
      yourOrder: await this.guestYourOrder(ctx),
    };
    if (!ctx.enabled) {
      return {
        ...base,
        enabled: false,
        muted: false,
        requests: [],
        bill: null,
      };
    }
    const rows = await this.prisma.serviceRequest.findMany({
      where: {
        businessId: ctx.businessId,
        tableId: ctx.table.id,
        status: { in: LIVE },
      },
      orderBy: { createdAt: 'asc' },
      take: 10,
    });
    const requests = rows.map((r) => this.guestView(r, ctx.deviceHash));
    const bill = requests.some((r) => r.type === 'bill')
      ? await this.guestBill(ctx)
      : null;
    return {
      ...base,
      enabled: true,
      muted: !!ctx.table.callsMutedUntil && ctx.table.callsMutedUntil > now,
      requests,
      bill,
    };
  }

  /**
   * The balance of this guest's accepted table-QR order on this table: the
   * order whose tracker opened the route, else the newest one this device
   * placed. Shown only on that guest's page (R5), never to anyone else.
   */
  private async guestBill(ctx: GuestContext): Promise<GuestBillDto | null> {
    const order = await this.guestOrder(ctx, [
      ...CLOSED_ORDER_STATUSES,
      'pending_approval',
    ]);
    const due = order ? Number(order.balanceDue) : 0;
    if (!order?.trackingToken || !(due > 0)) return null;
    return {
      balanceDue: Math.round(due * 100) / 100,
      currency: ctx.currency,
      trackingToken: order.trackingToken,
    };
  }

  /**
   * CQ-22 (R-18): this guest's open order on this table (accepted or still
   * waiting for staff), for the "Your order" link after a re-scan. The same
   * device-or-tracker match as the bill: never another guest's order.
   */
  private async guestYourOrder(
    ctx: GuestContext,
  ): Promise<GuestYourOrderDto | null> {
    const order = await this.guestOrder(ctx, CLOSED_ORDER_STATUSES);
    if (!order?.trackingToken) return null;
    return {
      trackingToken: order.trackingToken,
      balanceDue: Math.round(Number(order.balanceDue ?? 0) * 100) / 100,
      currency: ctx.currency,
      awaitingApproval: order.status === 'pending_approval',
    };
  }

  /** This device's (or the opening tracker's) newest table-QR order here. */
  private guestOrder(ctx: GuestContext, excluded: readonly string[]) {
    return this.prisma.order.findFirst({
      where: {
        businessId: ctx.businessId,
        tableId: ctx.table.id,
        orderSource: 'customer_qr',
        deletedAt: null,
        trackingToken: { not: null },
        status: { notIn: [...excluded] },
        ...(ctx.viaOrderId
          ? { id: ctx.viaOrderId }
          : { qrDeviceHash: ctx.deviceHash }),
      },
      orderBy: { createdAt: 'desc' },
      select: { balanceDue: true, trackingToken: true, status: true },
    });
  }

  /**
   * `POST public/order/:slug/service-requests`. A repeat of a live call of
   * the same type at the table returns it (`deduplicated: true`), so a
   * double tap or a second guest never makes a second alert.
   */
  async createFromGuest(
    slug: string,
    dto: CreateServiceRequestDto,
    device: QrDevice,
    now = new Date(),
  ): Promise<{ request: GuestServiceRequestDto; deduplicated: boolean }> {
    const ctx = await this.guestContext(slug, dto, device);
    const { businessId, table, deviceHash } = ctx;
    if (!ctx.enabled) {
      throw new ConflictException({
        code: 'SERVICE_REQUESTS_OFF',
        message:
          'Calling staff from the table isn’t on here. Please ask a staff member.',
      });
    }
    // BE-OO-29 gates: a device staff marked as spam, a paused table.
    await assertNotBlockedOrPaused(
      this.prisma,
      { businessId, table, deviceHash, phoneHash: '' },
      now,
    );
    if (table.callsMutedUntil && table.callsMutedUntil > now) {
      throw new ConflictException({
        code: 'TABLE_CALLS_MUTED',
        message: 'Please ask a staff member.',
      });
    }
    // The ordering gates, when the business turned them on (§2.5).
    if (
      ctx.ordering.qrRequireSeated &&
      !(await isTableSeated(this.prisma, businessId, table))
    ) {
      throw tableNotSeated();
    }
    const store = getQrCounterStore();
    if (ctx.ordering.qrTablePin) {
      await assertTablePin(this.prisma, store, {
        businessId,
        tableId: table.id,
        deviceHash,
        tablePin: dto.tablePin,
      });
    }

    const live = await this.findLive(businessId, table.id, dto.type);
    if (live) {
      return { request: this.guestView(live, deviceHash), deduplicated: true };
    }

    // Cooldown: the same request answered (or missed) here under a minute ago.
    const recent = await this.prisma.serviceRequest.findFirst({
      where: {
        businessId,
        tableId: table.id,
        type: dto.type,
        status: { in: ['resolved', 'expired'] },
        closedAt: {
          gt: new Date(now.getTime() - SERVICE_REQUEST_LIMITS.cooldownMs),
        },
      },
      orderBy: { closedAt: 'desc' },
      select: { closedAt: true },
    });
    if (recent?.closedAt) {
      const retryAfter = Math.max(
        1,
        Math.ceil(
          (recent.closedAt.getTime() +
            SERVICE_REQUEST_LIMITS.cooldownMs -
            now.getTime()) /
            1000,
        ),
      );
      throw new HttpException(
        {
          code: 'SERVICE_REQUEST_COOLDOWN',
          message: `Staff just answered this. You can ask again in ${retryAfter} s.`,
          retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // Hourly caps (Redis; a missing Redis allows, like the QR order caps).
    const byDevice = await store.get(deviceCapKey(businessId, deviceHash));
    const byTable = await store.get(tableCapKey(businessId, table.id));
    if (
      (byDevice !== null && byDevice >= SERVICE_REQUEST_LIMITS.devicePerHour) ||
      (byTable !== null && byTable >= SERVICE_REQUEST_LIMITS.tablePerHour)
    ) {
      throw new HttpException(
        {
          code: 'SERVICE_REQUEST_LIMIT',
          message: 'Too many calls from this table. Please ask a staff member.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let row: ServiceRequest;
    try {
      row = await this.prisma.serviceRequest.create({
        data: {
          businessId,
          tableId: table.id,
          type: dto.type,
          status: 'open',
          source: 'qr',
          deviceHash,
          sessionId: sessionKeyOf(table.currentSession),
        },
      });
    } catch (err) {
      // Two taps at once: the partial unique index let one through.
      if (!isUniqueViolation(err)) throw err;
      const winner = await this.findLive(businessId, table.id, dto.type);
      if (!winner) throw err;
      return {
        request: this.guestView(winner, deviceHash),
        deduplicated: true,
      };
    }
    await store.incr(deviceCapKey(businessId, deviceHash), QR_HOUR_MS);
    await store.incr(tableCapKey(businessId, table.id), QR_HOUR_MS);

    await this.broadcast(
      businessId,
      [row],
      SERVICE_REQUEST_SOCKET_EVENTS.requested,
    );
    // Push E6 to the floor staff on shift (never throws).
    emitServiceRequestCreated(this.events, businessId, row.id);
    return { request: this.guestView(row, deviceHash), deduplicated: false };
  }

  /** `POST public/order/:slug/service-requests/:id/cancel`: this device's own call only. */
  async cancelFromGuest(
    slug: string,
    id: string,
    auth: GuestTableAuthDto,
    device: QrDevice,
    now = new Date(),
  ): Promise<{ request: GuestServiceRequestDto }> {
    const ctx = await this.guestContext(slug, auth, device);
    const row = await this.prisma.serviceRequest.findFirst({
      where: { id, businessId: ctx.businessId, tableId: ctx.table.id },
    });
    // Someone else's call at the table looks the same as no call.
    if (!row || row.deviceHash !== ctx.deviceHash) throw requestNotFound();
    if (!LIVE.includes(row.status)) {
      return { request: this.guestView(row, ctx.deviceHash) };
    }
    const done = await this.prisma.serviceRequest.updateMany({
      where: { id, businessId: ctx.businessId, status: { in: LIVE } },
      data: { status: 'cancelled', closedAt: now },
    });
    const fresh = await this.prisma.serviceRequest.findFirst({
      where: { id, businessId: ctx.businessId },
    });
    if (done.count === 1 && fresh) {
      await this.broadcast(ctx.businessId, [fresh]);
    }
    return { request: this.guestView(fresh ?? row, ctx.deviceHash) };
  }

  private findLive(businessId: string, tableId: string, type: string) {
    return this.prisma.serviceRequest.findFirst({
      where: { businessId, tableId, type, status: { in: LIVE } },
    });
  }

  // ── Staff ────────────────────────────────────────────────────────────────

  /** Staff rows with table labels and acknowledger names (one query each). */
  private async staffViews(
    businessId: string,
    rows: ServiceRequest[],
  ): Promise<StaffServiceRequestDto[]> {
    if (rows.length === 0) return [];
    const tableIds = [...new Set(rows.map((r) => r.tableId))];
    const userIds = [
      ...new Set(
        rows.map((r) => r.acknowledgedById).filter((x): x is string => !!x),
      ),
    ];
    const [tables, users] = await Promise.all([
      this.prisma.table.findMany({
        where: { businessId, id: { in: tableIds } },
        select: { id: true, tableNumber: true, displayName: true },
      }),
      userIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true },
          })
        : Promise.resolve([] as { id: string; name: string | null }[]),
    ]);
    const label = new Map(tables.map((t) => [t.id, tableLabelOf(t)]));
    const name = new Map(users.map((u) => [u.id, u.name?.trim() || 'Staff']));
    return rows.map((r) => ({
      id: r.id,
      tableId: r.tableId,
      tableLabel: label.get(r.tableId) ?? 'Table',
      type: r.type as ServiceRequestType,
      status: r.status as ServiceRequestStatus,
      ackById: r.acknowledgedById,
      ackByName: r.acknowledgedById
        ? (name.get(r.acknowledgedById) ?? 'Staff')
        : null,
      createdAt: r.createdAt.toISOString(),
      acknowledgedAt: iso(r.acknowledgedAt),
    }));
  }

  /** After the write: one event per row on the business room. Never throws. */
  private async broadcast(
    businessId: string,
    rows: ServiceRequest[],
    event: string = SERVICE_REQUEST_SOCKET_EVENTS.updated,
  ): Promise<void> {
    if (!this.gateway?.server || rows.length === 0) return;
    try {
      const views = await this.staffViews(businessId, rows);
      for (const v of views) {
        const payload: ServiceRequestSocketPayload = {
          id: v.id,
          tableId: v.tableId,
          tableLabel: v.tableLabel,
          type: v.type,
          status: v.status,
          ackById: v.ackById,
          ackByName: v.ackByName,
          createdAt: v.createdAt,
          acknowledgedAt: v.acknowledgedAt,
        };
        this.gateway.server.to(`business:${businessId}`).emit(event, payload);
      }
    } catch (err) {
      this.logger.warn(
        `service request broadcast failed: ${(err as Error).message}`,
      );
    }
  }

  /** `GET business/:id/service-requests`: the floor's calls and muted tables. */
  async listForStaff(
    businessId: string,
    statuses: ServiceRequestStatus[],
    now = new Date(),
  ): Promise<StaffServiceRequestsResponseDto> {
    const [rows, muted] = await Promise.all([
      this.prisma.serviceRequest.findMany({
        where: { businessId, status: { in: statuses } },
        orderBy: { createdAt: 'asc' },
        take: 200,
      }),
      this.prisma.table.findMany({
        where: { businessId, callsMutedUntil: { gt: now } },
        select: { id: true, callsMutedUntil: true },
      }),
    ]);
    return {
      requests: await this.staffViews(businessId, rows),
      mutedTables: muted.map((t) => ({
        tableId: t.id,
        until: t.callsMutedUntil.toISOString(),
      })),
      serverTime: now.toISOString(),
    };
  }

  private async one(businessId: string, id: string) {
    const row = await this.prisma.serviceRequest.findFirst({
      where: { id, businessId },
    });
    if (!row) throw requestNotFound();
    return row;
  }

  private async viewOf(businessId: string, row: ServiceRequest) {
    return (await this.staffViews(businessId, [row]))[0];
  }

  /**
   * "On my way": only from `open`, so the first tap wins. A second tap by
   * the same person is a no-op; anyone else gets 409
   * `SERVICE_REQUEST_ALREADY_TAKEN` with who has it.
   */
  async acknowledge(
    businessId: string,
    id: string,
    userId: string,
    now = new Date(),
  ): Promise<{ request: StaffServiceRequestDto }> {
    const done = await this.prisma.serviceRequest.updateMany({
      where: { id, businessId, status: 'open' },
      data: {
        status: 'acknowledged',
        acknowledgedAt: now,
        acknowledgedById: userId,
      },
    });
    const row = await this.one(businessId, id);
    const view = await this.viewOf(businessId, row);
    if (done.count === 1) {
      await this.broadcast(businessId, [row]);
      return { request: view };
    }
    if (row.status === 'acknowledged') {
      if (row.acknowledgedById === userId) return { request: view };
      throw new ConflictException({
        code: 'SERVICE_REQUEST_ALREADY_TAKEN',
        message: `${view.ackByName ?? 'Someone'} is already on the way.`,
        details: {
          ackByName: view.ackByName,
          acknowledgedAt: view.acknowledgedAt,
        },
      });
    }
    if (row.status === 'resolved') return { request: view };
    throw requestClosed(row.status);
  }

  /** "Done": from open or acknowledged. Resolving a resolved call is a no-op. */
  async resolve(
    businessId: string,
    id: string,
    userId: string,
    now = new Date(),
  ): Promise<{ request: StaffServiceRequestDto }> {
    const done = await this.prisma.serviceRequest.updateMany({
      where: { id, businessId, status: { in: LIVE } },
      data: {
        status: 'resolved',
        resolvedAt: now,
        resolvedById: userId,
        closedAt: now,
      },
    });
    const row = await this.one(businessId, id);
    if (done.count === 1) await this.broadcast(businessId, [row]);
    else if (row.status !== 'resolved') throw requestClosed(row.status);
    return { request: await this.viewOf(businessId, row) };
  }

  /**
   * "Mark as prank" (MANAGER+): resolves the call and blocks its device from
   * QR ordering and calls at this business for 30 days, the same block a QR
   * order rejected as spam gets (BE-OO-29). Audited.
   */
  async markSpam(
    businessId: string,
    id: string,
    userId: string,
    now = new Date(),
  ): Promise<{ request: StaffServiceRequestDto; blocked: boolean }> {
    const { row, changed, blocked } = await this.prisma.$transaction(
      async (tx) => {
        const before = await tx.serviceRequest.findFirst({
          where: { id, businessId },
        });
        if (!before) throw requestNotFound();
        const upd = await tx.serviceRequest.updateMany({
          where: { id, businessId, status: { in: LIVE } },
          data: {
            status: 'resolved',
            resolvedAt: now,
            resolvedById: userId,
            closedAt: now,
          },
        });
        let didBlock = false;
        if (before.deviceHash) {
          const expiresAt = new Date(
            now.getTime() + QR_BLOCK_DAYS * 86_400_000,
          );
          await tx.qrBlock.upsert({
            where: {
              businessId_kind_valueHash: {
                businessId,
                kind: 'device',
                valueHash: before.deviceHash,
              },
            },
            create: {
              businessId,
              kind: 'device',
              valueHash: before.deviceHash,
              createdBy: userId,
              expiresAt,
            },
            update: { createdBy: userId, expiresAt },
          });
          didBlock = true;
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'service_request.spam',
            resource: 'service_request',
            resourceId: id,
            details: {
              type: before.type,
              tableId: before.tableId,
              blocked: didBlock,
            },
          },
        });
        const after = await tx.serviceRequest.findFirst({
          where: { id, businessId },
        });
        return {
          row: after ?? before,
          changed: upd.count === 1,
          blocked: didBlock,
        };
      },
    );
    if (changed) await this.broadcast(businessId, [row]);
    return { request: await this.viewOf(businessId, row), blocked };
  }

  /**
   * Mute guest calls from a table (MANAGER+, 30 min by default). The table's
   * live calls are cleared with it: muting means "stop the alerts". Audited.
   */
  async muteTable(
    businessId: string,
    tableId: string,
    minutes: number,
    userId: string,
    now = new Date(),
  ): Promise<{ tableId: string; callsMutedUntil: string | null }> {
    const until = new Date(now.getTime() + minutes * 60_000);
    const cleared = await this.prisma.$transaction(async (tx) => {
      const upd = await tx.table.updateMany({
        where: { id: tableId, businessId },
        data: { callsMutedUntil: until },
      });
      if (upd.count === 0) throw new NotFoundException('Table not found');
      const live = await tx.serviceRequest.findMany({
        where: { businessId, tableId, status: { in: LIVE } },
        select: { id: true },
      });
      if (live.length) {
        await tx.serviceRequest.updateMany({
          where: {
            businessId,
            id: { in: live.map((r) => r.id) },
            status: { in: LIVE },
          },
          data: {
            status: 'resolved',
            resolvedAt: now,
            resolvedById: userId,
            closedAt: now,
          },
        });
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'table.calls_muted',
          resource: 'table',
          resourceId: tableId,
          details: {
            minutes,
            until: until.toISOString(),
            cleared: live.length,
          },
        },
      });
      return live.length
        ? tx.serviceRequest.findMany({
            where: { businessId, id: { in: live.map((r) => r.id) } },
          })
        : [];
    });
    await this.broadcast(businessId, cleared);
    return { tableId, callsMutedUntil: until.toISOString() };
  }

  async unmuteTable(
    businessId: string,
    tableId: string,
    userId: string,
  ): Promise<{ tableId: string; callsMutedUntil: string | null }> {
    const upd = await this.prisma.table.updateMany({
      where: { id: tableId, businessId },
      data: { callsMutedUntil: null },
    });
    if (upd.count === 0) throw new NotFoundException('Table not found');
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId,
        action: 'table.calls_unmuted',
        resource: 'table',
        resourceId: tableId,
      },
    });
    return { tableId, callsMutedUntil: null };
  }

  // ── System ───────────────────────────────────────────────────────────────

  /**
   * The minute sweep (D-WC-7): `open` for 15 min → `expired` (a missed call,
   * kept for analytics); `acknowledged` for 10 min → `resolved` (so a stale
   * guest tab never shows "on the way" forever). Each row is a conditional
   * update, so a staff tap in the same instant wins or loses cleanly.
   */
  async sweep(
    now = new Date(),
    batch = 200,
  ): Promise<{ expired: number; resolved: number }> {
    const stale = await this.prisma.serviceRequest.findMany({
      where: {
        status: 'open',
        createdAt: {
          lt: new Date(now.getTime() - SERVICE_REQUEST_LIMITS.expireOpenMs),
        },
      },
      orderBy: { createdAt: 'asc' },
      take: batch,
      select: { id: true, businessId: true },
    });
    const longAcked = await this.prisma.serviceRequest.findMany({
      where: {
        status: 'acknowledged',
        acknowledgedAt: {
          lt: new Date(now.getTime() - SERVICE_REQUEST_LIMITS.autoResolveMs),
        },
      },
      orderBy: { acknowledgedAt: 'asc' },
      take: batch,
      select: { id: true, businessId: true },
    });

    const changed = new Map<string, string[]>();
    const note = (businessId: string, id: string) =>
      changed.set(businessId, [...(changed.get(businessId) ?? []), id]);

    let expired = 0;
    for (const r of stale) {
      const u = await this.prisma.serviceRequest.updateMany({
        where: { id: r.id, businessId: r.businessId, status: 'open' },
        data: { status: 'expired', closedAt: now },
      });
      if (u.count === 1) {
        expired += 1;
        note(r.businessId, r.id);
      }
    }
    let resolved = 0;
    for (const r of longAcked) {
      const u = await this.prisma.serviceRequest.updateMany({
        where: {
          id: r.id,
          businessId: r.businessId,
          status: 'acknowledged',
        },
        data: { status: 'resolved', resolvedAt: now, closedAt: now },
      });
      if (u.count === 1) {
        resolved += 1;
        note(r.businessId, r.id);
      }
    }
    for (const [businessId, ids] of changed) {
      const rows = await this.prisma.serviceRequest.findMany({
        where: { businessId, id: { in: ids } },
      });
      await this.broadcast(businessId, rows);
    }
    return { expired, resolved };
  }

  /**
   * A completed order on a table answers its "Bring the bill" call (§2.5:
   * settling the bill closes it). System resolve: no staff id.
   */
  async resolveBillCalls(
    businessId: string,
    tableId: string,
    now = new Date(),
  ): Promise<number> {
    const live = await this.prisma.serviceRequest.findMany({
      where: { businessId, tableId, type: 'bill', status: { in: LIVE } },
      select: { id: true },
    });
    if (live.length === 0) return 0;
    const ids = live.map((r) => r.id);
    const u = await this.prisma.serviceRequest.updateMany({
      where: { businessId, id: { in: ids }, status: { in: LIVE } },
      data: { status: 'resolved', resolvedAt: now, closedAt: now },
    });
    const rows = await this.prisma.serviceRequest.findMany({
      where: { businessId, id: { in: ids } },
    });
    await this.broadcast(businessId, rows);
    return u.count;
  }
}
