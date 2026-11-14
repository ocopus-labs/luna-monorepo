import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import {
  REMOTE_APPROVAL_LIMITS,
  type RemoteApprovalReauthMethod,
  type RemoteApprovalStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService, type AuditContext } from 'src/lib/common';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import type { AuthConfig } from 'src/lib/auth/auth.config';
import type { RequestDevice } from 'src/lib/auth/device-auth';
import {
  ApprovalRequestedEvent,
  emitApprovalRequested,
} from 'src/lib/events/push.events';
import {
  MANAGER_APPROVAL_CHANGED_EVENT,
  ManagerApprovalChangedEvent,
} from 'src/lib/events/manager-approval.events';
import type { CreateRemoteApprovalDto, RemoteApprovalDecisionDto } from './dto';
import {
  APPROVAL_TTL_MS,
  NO_DISCOUNT,
  discountAmountOn,
  newApprovalToken,
  voidApprovalColumns,
} from './manager-approval.tokens';
import {
  assertApprovableLine,
  assertLineFields,
} from './manager-approval.service';

/** Wrong re-auth passwords in this window before the password stops being offered. */
export const REAUTH_FAILURE_WINDOW_MS = 15 * 60_000;
export const REAUTH_MAX_FAILURES = 5;

/** Orders a discount can no longer be approved for. */
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

const isManagerOrAbove = (role: string) =>
  getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER);

type RequestRow = Prisma.ManagerApprovalRequestGetPayload<object>;

/** What a request is for, as stored. */
interface RequestColumns {
  discountType: string;
  discountValue: number;
  itemId: string | null;
  approvedQuantity: number | null;
  subtotal: number | null;
  maxAmount: number | null;
}

/**
 * The audit details of a request (ids, enums and the discount; never a
 * name): a discount names its type and value, an order action (CQ-11) its
 * action, line and units.
 */
export function requestAuditDetails(
  row: Pick<
    RequestRow,
    'action' | 'discountType' | 'discountValue' | 'orderId'
  > & {
    itemId?: string | null;
    approvedQuantity?: number | null;
  },
): Record<string, unknown> {
  const terms =
    row.action === 'discount'
      ? {
          discountType: row.discountType,
          discountValue: Number(row.discountValue),
        }
      : {
          ...(row.itemId && { itemId: row.itemId }),
          ...(row.approvedQuantity && { quantity: row.approvedQuantity }),
        };
  return {
    action: row.action,
    ...terms,
    ...(row.orderId && { orderId: row.orderId }),
  };
}

function assertPercentage(value: number): void {
  if (value > 100) {
    throw new BadRequestException('A percentage discount is at most 100%.');
  }
}

/**
 * The approver must see what a discount takes off: a percentage needs a
 * subtotal, and a fixed amount can't be more than it.
 */
function assertDiscountFits(
  discount: { type: 'percentage' | 'fixed'; value: number },
  subtotal: number | null,
): void {
  if (subtotal === null) {
    if (discount.type !== 'percentage') return;
    throw new BadRequestException(
      'Send the cart subtotal with a percentage request, so the approver sees what it takes off.',
    );
  }
  if (discount.type === 'fixed' && discount.value > subtotal) {
    throw new BadRequestException('The discount is more than the subtotal.');
  }
}

/** A line of the order's items JSON, by id. */
function lineOf(
  items: unknown,
  itemId: string | null,
): { name?: unknown; quantity?: unknown } | undefined {
  if (!itemId || !Array.isArray(items)) return undefined;
  return (items as Array<{ id?: unknown } | null>).find(
    (i) => i?.id === itemId,
  ) as { name?: unknown; quantity?: unknown } | undefined;
}

/** CQ-11: the line a pending void request names, for the approver. */
function pendingItem(
  r: Pick<RequestRow, 'itemId' | 'approvedQuantity'>,
  items: unknown,
) {
  if (!r.itemId) return null;
  const line = lineOf(items, r.itemId);
  const lineQuantity = Number(line?.quantity);
  return {
    id: r.itemId,
    name: typeof line?.name === 'string' ? line.name : null,
    quantity: r.approvedQuantity,
    lineQuantity: line && Number.isFinite(lineQuantity) ? lineQuantity : null,
  };
}

/** The approver as the guards resolved them. */
export interface RemoteApprover {
  userId: string;
  role: string;
  /** The `BusinessUser` id; absent for a franchise owner reaching a location. */
  memberId: string | null;
}

/** What the server knows about how the approver signed in just now. */
export interface ReauthEvidence {
  /** Better Auth's session row: `createdAt` and the device it is bound to. */
  session: {
    createdAt?: Date | string | null;
    deviceId?: string | null;
    /** Set on a support (impersonation) session: the admin's user id. */
    impersonatedBy?: string | null;
  } | null;
  /** The verified device that signed this request, if any. */
  device: RequestDevice | null;
}

/** Where a request stands, with a pending row past its deadline read as expired. */
export function effectiveStatus(
  row: Pick<RequestRow, 'status' | 'expiresAt' | 'claimedAt'>,
  now: Date = new Date(),
): RemoteApprovalStatus {
  if (row.status === 'pending' && row.expiresAt <= now) return 'expired';
  if (row.status === 'approved' && !row.claimedAt && row.expiresAt <= now) {
    return 'expired';
  }
  return row.status as RemoteApprovalStatus;
}

/**
 * Which re-auth this request can use (brief §7.2: "biometric-unlocked device
 * signature + session younger than 5 min, or password"), pure for tests.
 *
 * - `device`: signed by the approver's own **personal** device, with the
 *   session bound to that same device (`session.deviceId`), so a cookie or a
 *   token lifted off the phone can't pass. The app shows the system
 *   biometric / screen-lock prompt before it sends the request; the plugin's
 *   gate is app-level, so the server's proof is the Keystore signature (see
 *   the PR's gaps for the Keystore-bound key follow-up).
 * - `session`: signed in within the last five minutes.
 * - `password`: always offered; checked separately.
 */
export function reauthMethodsFor(
  approverUserId: string,
  evidence: ReauthEvidence,
  now: Date = new Date(),
): RemoteApprovalReauthMethod[] {
  const out: RemoteApprovalReauthMethod[] = [];
  // A support session is always freshly created and isn't the owner's
  // phone: only the owner's password could approve (and the impersonation
  // policy blocks the route for support sessions anyway).
  if (evidence.session?.impersonatedBy) return ['password'];
  const d = evidence.device;
  if (
    d &&
    d.kind === 'personal' &&
    d.userId === approverUserId &&
    !!evidence.session?.deviceId &&
    evidence.session.deviceId === d.id
  ) {
    out.push('device');
  }
  const created = evidence.session?.createdAt
    ? new Date(evidence.session.createdAt).getTime()
    : NaN;
  if (
    Number.isFinite(created) &&
    now.getTime() - created <= REMOTE_APPROVAL_LIMITS.reauthWindowMs &&
    now.getTime() - created >= -60_000
  ) {
    out.push('session');
  }
  out.push('password');
  return out;
}

/**
 * Remote manager approval (BE-NAT-01, NAT-08; native-apps-brief §2.2, §6.3
 * E8, §7.2, D-N15, R-N13).
 *
 * 1. A cashier asks (`create`): a pending row for the exact discount, bound
 *    to their user and, when known, the order. E8 goes to eligible approvers
 *    (no amounts in the push), the business room hears the id and status.
 * 2. An owner or manager decides on Owner home. Approve needs fresh re-auth
 *    (`reauthMethodsFor`) and is a conditional update only one decision can
 *    win; the same approver repeating it gets the same answer (idempotent).
 *    Deny needs no re-auth: it can only take a discount away.
 * 3. The cashier claims an approved request once (`claim`) and gets the same
 *    two-minute, single-use token as the PIN path. The order routes check and
 *    consume it inside their transaction against the server-priced order, so
 *    nothing here trusts or computes an amount.
 *
 * Every create, decision, refusal of re-auth and claim is audited. Pending
 * rows expire lazily (read as `expired` past `expiresAt`).
 */
@Injectable()
export class RemoteApprovalService {
  private readonly logger = new Logger(RemoteApprovalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly events: EventEmitter2,
    private readonly betterAuth: BetterAuthService<AuthConfig>,
  ) {}

  private static notFound(): NotFoundException {
    return new NotFoundException({
      code: 'MANAGER_APPROVAL_REQUEST_NOT_FOUND',
      message: 'That approval request was not found.',
    });
  }

  private static closed(status: RemoteApprovalStatus | 'claimed') {
    return new ConflictException({
      code: 'MANAGER_APPROVAL_REQUEST_CLOSED',
      message:
        status === 'expired'
          ? 'This request has expired. The till can ask again.'
          : 'This request has already been dealt with.',
      details: { status },
    });
  }

  private changed(
    businessId: string,
    requestId: string,
    status: RemoteApprovalStatus | 'claimed',
  ): void {
    try {
      this.events.emit(
        MANAGER_APPROVAL_CHANGED_EVENT,
        new ManagerApprovalChangedEvent(businessId, requestId, status),
      );
    } catch {
      // Live updates are a nudge; the till also polls the request.
    }
  }

  private async loadOpenOrder(
    db: Pick<Prisma.TransactionClient, 'order'>,
    businessId: string,
    orderId: string,
  ) {
    const order = await db.order.findFirst({
      where: { id: orderId, businessId },
      select: {
        id: true,
        status: true,
        deletedAt: true,
        pricing: true,
        items: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.deletedAt || CLOSED_ORDER_STATUSES.includes(order.status)) {
      throw new ConflictException({
        code: 'MANAGER_APPROVAL_ORDER_CLOSED',
        message: 'That order is no longer open.',
      });
    }
    return order;
  }

  // ── The till ────────────────────────────────────────────────────────────

  /**
   * The discount a request is for (BE-NAT-01). The subtotal the approver
   * decides on: the order's own (server) when the request is bound to one,
   * else the till's quoted cart subtotal. The cap computed from it travels
   * with the token, and the order routes refuse a discount worth more (the
   * cart can't grow after the approval).
   */
  private async discountColumns(
    businessId: string,
    dto: CreateRemoteApprovalDto,
  ): Promise<RequestColumns> {
    const discount = dto.discount;
    if (!discount) throw new BadRequestException('discount is required');
    if (discount.type === 'percentage') assertPercentage(discount.value);
    const subtotal = await this.subtotalFor(businessId, dto);
    assertDiscountFits(discount, subtotal);
    return {
      discountType: discount.type,
      discountValue: discount.value,
      itemId: null,
      approvedQuantity: null,
      subtotal,
      maxAmount:
        subtotal === null
          ? discount.value
          : discountAmountOn(discount, subtotal),
    };
  }

  /** The bound order's server subtotal, else the till's quoted one. */
  private async subtotalFor(
    businessId: string,
    dto: CreateRemoteApprovalDto,
  ): Promise<number | null> {
    if (!dto.orderId) return dto.subtotal ?? null;
    const order = await this.loadOpenOrder(
      this.prisma,
      businessId,
      dto.orderId,
    );
    const s = Number(
      (order.pricing as { subtotal?: unknown } | null)?.subtotal,
    );
    return Number.isFinite(s) ? s : null;
  }

  /**
   * CQ-11: an order action (`void_after_kot`, `cancel_order`), bound like the
   * PIN path's: to the open order, and a void to a line on it and (CQ-8) the
   * units it takes off, fewer than the line holds. No discount, no amount.
   */
  private async actionColumns(
    businessId: string,
    action: 'void_after_kot' | 'cancel_order',
    dto: CreateRemoteApprovalDto,
  ): Promise<RequestColumns> {
    if (!dto.orderId) {
      throw new BadRequestException('orderId is required for this approval');
    }
    const order = await this.loadOpenOrder(
      this.prisma,
      businessId,
      dto.orderId,
    );
    if (dto.itemId) assertApprovableLine(order.items, dto);
    const columns =
      action === 'void_after_kot'
        ? voidApprovalColumns(dto.quantity)
        : { ...NO_DISCOUNT, approvedQuantity: null };
    return {
      ...columns,
      itemId: dto.itemId ?? null,
      subtotal: null,
      maxAmount: null,
    };
  }

  /**
   * A cashier asks a manager's phone to approve a discount or (CQ-11) a void
   * after the KOT or a cancel of a sent or paid order.
   */
  async create(
    businessId: string,
    requestedByUserId: string,
    dto: CreateRemoteApprovalDto,
    context?: AuditContext,
    now: Date = new Date(),
  ) {
    const action = dto.action ?? 'discount';
    assertLineFields(action, dto);
    const columns =
      action === 'discount'
        ? await this.discountColumns(businessId, dto)
        : await this.actionColumns(businessId, action, dto);

    const open = await this.prisma.managerApprovalRequest.count({
      where: {
        businessId,
        requestedByUserId,
        status: 'pending',
        expiresAt: { gt: now },
      },
    });
    if (open >= REMOTE_APPROVAL_LIMITS.maxOpenPerRequester) {
      throw new HttpException(
        {
          code: 'MANAGER_APPROVAL_REQUEST_LIMIT',
          message:
            'You already have requests waiting. Cancel one or wait for an answer.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const row = await this.prisma.managerApprovalRequest.create({
      data: {
        businessId,
        requestedByUserId,
        action,
        ...columns,
        orderId: dto.orderId ?? null,
        status: 'pending',
        expiresAt: new Date(
          now.getTime() + REMOTE_APPROVAL_LIMITS.requestTtlMs,
        ),
      },
    });
    await this.auditLogService.create(
      businessId,
      requestedByUserId,
      'manager_approval.remote_requested',
      'manager_approval_request',
      row.id,
      {
        ...requestAuditDetails(row),
        ...(action === 'discount' && { maxAmount: columns.maxAmount }),
      },
      context,
    );
    emitApprovalRequested(
      this.events,
      new ApprovalRequestedEvent(businessId, row.id, requestedByUserId),
    );
    this.changed(businessId, row.id, 'pending');
    return { id: row.id, status: 'pending' as const, expiresAt: row.expiresAt };
  }

  /** The caller's own request, for the till's poll fallback. */
  async getOwn(
    businessId: string,
    userId: string,
    requestId: string,
    now: Date = new Date(),
  ) {
    const row = await this.prisma.managerApprovalRequest.findFirst({
      where: {
        id: requestId,
        businessId,
        requestedByUserId: userId,
      },
    });
    if (!row) throw RemoteApprovalService.notFound();
    const approver = row.decidedByUserId
      ? await this.prisma.user.findUnique({
          where: { id: row.decidedByUserId },
          select: { name: true },
        })
      : null;
    return {
      id: row.id,
      status: effectiveStatus(row, now),
      claimed: !!row.claimedAt,
      expiresAt: row.expiresAt,
      decidedAt: row.decidedAt,
      decidedByName: approver?.name ?? null,
    };
  }

  /** The requesting cashier withdraws a pending request. */
  async cancel(
    businessId: string,
    userId: string,
    requestId: string,
    context?: AuditContext,
    now: Date = new Date(),
  ) {
    const res = await this.prisma.managerApprovalRequest.updateMany({
      where: {
        id: requestId,
        businessId,
        requestedByUserId: userId,
        status: 'pending',
      },
      data: { status: 'cancelled', decidedAt: now },
    });
    if (res.count !== 1) {
      const row = await this.prisma.managerApprovalRequest.findFirst({
        where: {
          id: requestId,
          businessId,
          requestedByUserId: userId,
        },
      });
      if (!row) throw RemoteApprovalService.notFound();
      if (row.status === 'cancelled')
        return { id: row.id, status: 'cancelled' as const };
      throw RemoteApprovalService.closed(effectiveStatus(row, now));
    }
    await this.auditLogService.create(
      businessId,
      userId,
      'manager_approval.remote_cancelled',
      'manager_approval_request',
      requestId,
      {},
      context,
    );
    this.changed(businessId, requestId, 'cancelled');
    return { id: requestId, status: 'cancelled' as const };
  }

  /**
   * The requesting cashier turns an approved request into a single-use
   * approval token, once. The token row is the PIN path's own
   * (`manager_approvals`), bound to this business, the approver, the
   * cashier, the exact discount and the order when there was one, so the
   * order routes need no change to re-validate and consume it.
   */
  async claim(
    businessId: string,
    userId: string,
    requestId: string,
    context?: AuditContext,
    now: Date = new Date(),
  ) {
    const { token, tokenHash } = newApprovalToken();
    const expiresAt = new Date(now.getTime() + APPROVAL_TTL_MS);

    const result = await this.prisma.$transaction(async (tx) => {
      const row = await tx.managerApprovalRequest.findFirst({
        where: {
          id: requestId,
          businessId,
          requestedByUserId: userId,
        },
      });
      if (!row) throw RemoteApprovalService.notFound();
      const status = effectiveStatus(row, now);
      if (status !== 'approved' || row.claimedAt || !row.decidedByUserId) {
        throw RemoteApprovalService.closed(row.claimedAt ? 'claimed' : status);
      }
      if (row.orderId) await this.loadOpenOrder(tx, businessId, row.orderId);
      // The approver must still be an active manager here (a demotion or
      // removal since the decision voids it), as the PIN path checks at issue.
      const approver = row.decidedByMemberId
        ? await tx.businessUser.findFirst({
            where: {
              id: row.decidedByMemberId,
              businessId,
              userId: row.decidedByUserId,
              status: 'active',
            },
            select: { role: true },
          })
        : null;
      if (!approver || !isManagerOrAbove(approver.role)) {
        throw new ForbiddenException({
          code: 'MANAGER_APPROVAL_NOT_MEMBER',
          message:
            'The manager who approved this is no longer a manager here. Ask again.',
        });
      }

      // Only one claim can win; a replay finds `claimedAt` set.
      const won = await tx.managerApprovalRequest.updateMany({
        where: {
          id: row.id,
          businessId,
          status: 'approved',
          claimedAt: null,
          expiresAt: { gt: now },
        },
        data: { claimedAt: now },
      });
      if (won.count !== 1) throw RemoteApprovalService.closed('claimed');

      const approval = await tx.managerApproval.create({
        data: {
          businessId,
          approverMemberId: row.decidedByMemberId!,
          approverUserId: row.decidedByUserId,
          requestedByUserId: row.requestedByUserId,
          // The request's own terms (CQ-11: a discount, or an order action
          // bound to its order, line and units), so the order routes'
          // existing checks apply unchanged.
          action: row.action,
          discountType: row.discountType,
          discountValue: row.discountValue,
          orderId: row.orderId,
          itemId: row.itemId,
          approvedQuantity: row.approvedQuantity,
          // What the approver saw it take off: the order routes refuse more.
          maxAmount: row.maxAmount,
          tokenHash,
          expiresAt,
        },
      });
      await tx.managerApprovalRequest.updateMany({
        where: { id: row.id, businessId },
        data: { approvalId: approval.id },
      });
      return { row, approval };
    });

    const approver = await this.prisma.user.findUnique({
      where: { id: result.row.decidedByUserId },
      select: { name: true },
    });
    await this.auditLogService.create(
      businessId,
      result.row.decidedByUserId,
      'manager_approval.granted',
      'manager_approval',
      result.approval.id,
      {
        requestedBy: userId,
        remote: true,
        requestId,
        ...requestAuditDetails(result.row),
      },
      context,
    );
    this.changed(businessId, requestId, 'claimed');
    return {
      approvalToken: token,
      expiresAt,
      approver: {
        memberId: result.approval.approverMemberId,
        name: approver?.name ?? null,
      },
    };
  }

  // ── Owner home ──────────────────────────────────────────────────────────

  /** Pending, unexpired requests an approver can act on (newest first). */
  async listPending(
    businessId: string,
    approverUserId: string,
    now: Date = new Date(),
  ) {
    const rows = await this.prisma.managerApprovalRequest.findMany({
      where: {
        businessId,
        status: 'pending',
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    if (!rows.length) return [];
    const userIds = [...new Set(rows.map((r) => r.requestedByUserId))];
    const orderIds = [
      ...new Set(rows.map((r) => r.orderId).filter((id): id is string => !!id)),
    ];
    const [users, orders] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true },
      }),
      this.prisma.order.findMany({
        where: { id: { in: orderIds }, businessId },
        select: {
          id: true,
          orderNumber: true,
          pricing: true,
          currency: true,
          items: true,
        },
      }),
    ]);
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const orderOf = new Map(orders.map((o) => [o.id, o]));
    return rows.map((r) => {
      const order = r.orderId ? orderOf.get(r.orderId) : undefined;
      const value = Number(r.discountValue);
      // The cap the approver approves; what the order routes enforce.
      const amount = r.maxAmount === null ? null : Number(r.maxAmount);
      const subtotal = r.subtotal === null ? null : Number(r.subtotal);
      return {
        id: r.id,
        action: r.action as 'discount' | 'void_after_kot' | 'cancel_order',
        discount:
          r.action === 'discount'
            ? { type: r.discountType as 'percentage' | 'fixed', value, amount }
            : null,
        // CQ-11: what a void takes off, by the line's name on the order.
        item: pendingItem(r, order?.items),
        requestedBy: {
          userId: r.requestedByUserId,
          name: nameOf.get(r.requestedByUserId) ?? null,
        },
        // Server values of the bound order only; a new sale has none yet.
        /** `order`: the order's own; `till`: the cart subtotal the till quoted. */
        subtotal,
        subtotalSource: order ? ('order' as const) : ('till' as const),
        order: order
          ? {
              id: order.id,
              orderNumber: order.orderNumber,
              subtotal,
              currency: order.currency,
            }
          : null,
        own: r.requestedByUserId === approverUserId,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
      };
    });
  }

  private async decideGuard(
    businessId: string,
    approver: RemoteApprover,
    requestId: string,
  ): Promise<RequestRow> {
    if (!isManagerOrAbove(approver.role)) {
      throw new ForbiddenException('Only a manager or owner can decide this.');
    }
    const row = await this.prisma.managerApprovalRequest.findFirst({
      where: { id: requestId, businessId },
    });
    if (!row) throw RemoteApprovalService.notFound();
    if (row.requestedByUserId === approver.userId) {
      throw new ForbiddenException({
        code: 'MANAGER_APPROVAL_SELF',
        message: 'You can’t approve your own request.',
      });
    }
    return row;
  }

  /** The same decision again by the same approver answers the same (idempotent). */
  private repeatOrClosed(
    row: RequestRow,
    approver: RemoteApprover,
    wanted: 'approved' | 'denied',
    now: Date,
  ) {
    if (row.status === wanted && row.decidedByUserId === approver.userId) {
      return { id: row.id, status: wanted, decidedAt: row.decidedAt };
    }
    throw RemoteApprovalService.closed(
      row.claimedAt ? 'claimed' : effectiveStatus(row, now),
    );
  }

  /** Check the approver's fresh re-auth; refusals are audited. */
  private async assertReauth(
    businessId: string,
    approver: RemoteApprover,
    requestId: string,
    dto: RemoteApprovalDecisionDto,
    evidence: ReauthEvidence,
    context: AuditContext | undefined,
    now: Date,
  ): Promise<{ via: RemoteApprovalReauthMethod; deviceId: string | null }> {
    let methods = reauthMethodsFor(approver.userId, evidence, now);
    // A brake on guessing the password from a stolen session: after
    // REAUTH_MAX_FAILURES wrong ones in the window, only the phone or a fresh
    // sign-in can approve (Better Auth's sign-in limits don't cover this path).
    if (methods.includes('password')) {
      const misses = await this.prisma.auditLog.count({
        where: {
          businessId,
          userId: approver.userId,
          action: 'manager_approval.remote_reauth_refused',
          createdAt: { gt: new Date(now.getTime() - REAUTH_FAILURE_WINDOW_MS) },
          details: { path: ['code'], equals: 'REAUTH_FAILED' },
        },
      });
      if (misses >= REAUTH_MAX_FAILURES) {
        methods = methods.filter((m) => m !== 'password');
      }
    }
    const method = dto.reauth?.method;
    const refuse = async (code: 'REAUTH_REQUIRED' | 'REAUTH_FAILED') => {
      await this.auditLogService.create(
        businessId,
        approver.userId,
        'manager_approval.remote_reauth_refused',
        'manager_approval_request',
        requestId,
        { method: method ?? null, code },
        context,
      );
      return code === 'REAUTH_FAILED'
        ? new ForbiddenException({
            code: 'REAUTH_FAILED',
            message: 'That password is not right.',
            details: { methods },
          })
        : new ForbiddenException({
            code: 'REAUTH_REQUIRED',
            message:
              'Confirm it’s you to approve: unlock with your fingerprint or face, or enter your password.',
            details: { methods },
          });
    };

    if (!method || !methods.includes(method))
      throw await refuse('REAUTH_REQUIRED');
    if (method === 'device') {
      return { via: 'device', deviceId: evidence.device?.id ?? null };
    }
    if (method === 'session') return { via: 'session', deviceId: null };
    const password = dto.reauth?.password;
    if (!password) throw await refuse('REAUTH_REQUIRED');
    if (!(await this.verifyPassword(approver.userId, password))) {
      throw await refuse('REAUTH_FAILED');
    }
    return { via: 'password', deviceId: evidence.device?.id ?? null };
  }

  /** Better Auth's own credential check (its hasher), without its fresh-session rule. */
  protected async verifyPassword(
    userId: string,
    password: string,
  ): Promise<boolean> {
    if (password.length > 256) return false;
    try {
      const ctx = await (
        this.betterAuth.instance as unknown as {
          $context: Promise<{
            internalAdapter: {
              findCredentialAccount(
                userId: string,
              ): Promise<{ password?: string | null } | null>;
            };
            password: {
              verify(input: {
                hash: string;
                password: string;
              }): Promise<boolean>;
            };
          }>;
        }
      ).$context;
      const account = await ctx.internalAdapter.findCredentialAccount(userId);
      if (!account?.password) return false;
      return await ctx.password.verify({ hash: account.password, password });
    } catch (err) {
      this.logger.warn(`Password re-auth failed to run: ${String(err)}`);
      return false;
    }
  }

  /**
   * Approve from a phone. Fresh re-auth first; then a conditional update
   * that only a pending, unexpired request can take. The approval window
   * restarts: the till must claim within `claimTtlMs`.
   */
  async approve(
    businessId: string,
    approver: RemoteApprover,
    requestId: string,
    dto: RemoteApprovalDecisionDto,
    evidence: ReauthEvidence,
    context?: AuditContext,
    now: Date = new Date(),
  ) {
    const row = await this.decideGuard(businessId, approver, requestId);
    if (row.status !== 'pending')
      return this.repeatOrClosed(row, approver, 'approved', now);
    // The token names the approving membership, like the PIN path's (a
    // franchise owner without a membership here approves at the till).
    if (!approver.memberId) {
      throw new ForbiddenException({
        code: 'MANAGER_APPROVAL_NOT_MEMBER',
        message:
          'Only a manager or owner with a membership at this location can approve remotely.',
      });
    }
    if (row.expiresAt <= now) throw RemoteApprovalService.closed('expired');

    const { via, deviceId } = await this.assertReauth(
      businessId,
      approver,
      requestId,
      dto,
      evidence,
      context,
      now,
    );

    const decided = await this.prisma.$transaction(async (tx) => {
      // R-N13: a daily cap per approver limits what a phished phone can do.
      // Counted under a per-approver lock, so parallel approvals can't each
      // see one below the cap.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`remote-approval:${businessId}:${approver.userId}`}))`;
      const today = await tx.managerApprovalRequest.count({
        where: {
          businessId,
          decidedByUserId: approver.userId,
          status: 'approved',
          decidedAt: { gt: new Date(now.getTime() - 24 * 3_600_000) },
        },
      });
      if (today >= REMOTE_APPROVAL_LIMITS.maxApprovalsPerApproverPerDay) {
        throw new HttpException(
          {
            code: 'MANAGER_APPROVAL_REQUEST_LIMIT',
            message:
              'You reached today’s limit of remote approvals. Approve at the till.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (row.orderId) await this.loadOpenOrder(tx, businessId, row.orderId);
      const won = await tx.managerApprovalRequest.updateMany({
        where: {
          id: row.id,
          businessId,
          status: 'pending',
          expiresAt: { gt: now },
        },
        data: {
          status: 'approved',
          decidedByUserId: approver.userId,
          decidedByMemberId: approver.memberId,
          decidedAt: now,
          decidedVia: via,
          decidedDeviceId: deviceId,
          expiresAt: new Date(
            now.getTime() + REMOTE_APPROVAL_LIMITS.claimTtlMs,
          ),
        },
      });
      return won.count === 1;
    });
    if (!decided) {
      const fresh = await this.prisma.managerApprovalRequest.findFirst({
        where: { id: row.id, businessId },
      });
      if (!fresh) throw RemoteApprovalService.notFound();
      return this.repeatOrClosed(fresh, approver, 'approved', now);
    }

    await this.auditLogService.create(
      businessId,
      approver.userId,
      'manager_approval.remote_approved',
      'manager_approval_request',
      row.id,
      {
        requestedBy: row.requestedByUserId,
        ...requestAuditDetails(row),
        via,
        ...(deviceId && { deviceId }),
      },
      context,
    );
    this.changed(businessId, row.id, 'approved');
    return { id: row.id, status: 'approved' as const, decidedAt: now };
  }

  /** Deny from a phone. No re-auth: denying only refuses (nothing changes). */
  async deny(
    businessId: string,
    approver: RemoteApprover,
    requestId: string,
    context?: AuditContext,
    now: Date = new Date(),
  ) {
    const row = await this.decideGuard(businessId, approver, requestId);
    if (row.status !== 'pending')
      return this.repeatOrClosed(row, approver, 'denied', now);
    const won = await this.prisma.managerApprovalRequest.updateMany({
      where: {
        id: row.id,
        businessId,
        status: 'pending',
        expiresAt: { gt: now },
      },
      data: {
        status: 'denied',
        decidedByUserId: approver.userId,
        decidedByMemberId: approver.memberId,
        decidedAt: now,
      },
    });
    if (won.count !== 1) {
      const fresh = await this.prisma.managerApprovalRequest.findFirst({
        where: { id: row.id, businessId },
      });
      if (!fresh) throw RemoteApprovalService.notFound();
      return this.repeatOrClosed(fresh, approver, 'denied', now);
    }
    await this.auditLogService.create(
      businessId,
      approver.userId,
      'manager_approval.remote_denied',
      'manager_approval_request',
      row.id,
      { requestedBy: row.requestedByUserId },
      context,
    );
    this.changed(businessId, row.id, 'denied');
    return { id: row.id, status: 'denied' as const, decidedAt: now };
  }
}
