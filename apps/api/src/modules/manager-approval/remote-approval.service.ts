import {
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
import { APPROVAL_TTL_MS, newApprovalToken } from './manager-approval.tokens';

/** Orders a discount can no longer be approved for. */
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

const isManagerOrAbove = (role: string) =>
  getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER);

type RequestRow = Prisma.ManagerApprovalRequestGetPayload<object>;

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
      where: { id: orderId, restaurantId: businessId },
      select: { id: true, status: true, deletedAt: true },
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

  /** A cashier asks for a discount approval from a manager's phone. */
  async create(
    businessId: string,
    requestedByUserId: string,
    dto: CreateRemoteApprovalDto,
    context?: AuditContext,
    now: Date = new Date(),
  ) {
    if (dto.orderId)
      await this.loadOpenOrder(this.prisma, businessId, dto.orderId);

    const open = await this.prisma.managerApprovalRequest.count({
      where: {
        restaurantId: businessId,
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
        restaurantId: businessId,
        requestedByUserId,
        action: 'discount',
        discountType: dto.discount.type,
        discountValue: dto.discount.value,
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
        discountType: dto.discount.type,
        discountValue: dto.discount.value,
        ...(dto.orderId && { orderId: dto.orderId }),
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
        restaurantId: businessId,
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
        restaurantId: businessId,
        requestedByUserId: userId,
        status: 'pending',
      },
      data: { status: 'cancelled', decidedAt: now },
    });
    if (res.count !== 1) {
      const row = await this.prisma.managerApprovalRequest.findFirst({
        where: {
          id: requestId,
          restaurantId: businessId,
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
          restaurantId: businessId,
          requestedByUserId: userId,
        },
      });
      if (!row) throw RemoteApprovalService.notFound();
      const status = effectiveStatus(row, now);
      if (status !== 'approved' || row.claimedAt || !row.decidedByUserId) {
        throw RemoteApprovalService.closed(row.claimedAt ? 'claimed' : status);
      }
      if (row.orderId) await this.loadOpenOrder(tx, businessId, row.orderId);

      // Only one claim can win; a replay finds `claimedAt` set.
      const won = await tx.managerApprovalRequest.updateMany({
        where: {
          id: row.id,
          restaurantId: businessId,
          status: 'approved',
          claimedAt: null,
          expiresAt: { gt: now },
        },
        data: { claimedAt: now },
      });
      if (won.count !== 1) throw RemoteApprovalService.closed('claimed');

      const approval = await tx.managerApproval.create({
        data: {
          restaurantId: businessId,
          approverMemberId: row.decidedByMemberId ?? row.decidedByUserId,
          approverUserId: row.decidedByUserId,
          requestedByUserId: row.requestedByUserId,
          action: 'discount',
          discountType: row.discountType,
          discountValue: row.discountValue,
          orderId: row.orderId,
          tokenHash,
          expiresAt,
        },
      });
      await tx.managerApprovalRequest.updateMany({
        where: { id: row.id, restaurantId: businessId },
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
        discountType: result.row.discountType,
        discountValue: Number(result.row.discountValue),
        ...(result.row.orderId && { orderId: result.row.orderId }),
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
        restaurantId: businessId,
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
        where: { id: { in: orderIds }, restaurantId: businessId },
        select: { id: true, orderNumber: true, pricing: true, currency: true },
      }),
    ]);
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const orderOf = new Map(orders.map((o) => [o.id, o]));
    return rows.map((r) => {
      const order = r.orderId ? orderOf.get(r.orderId) : undefined;
      const pricing = (order?.pricing ?? null) as { subtotal?: unknown } | null;
      const subtotal = Number(pricing?.subtotal);
      const value = Number(r.discountValue);
      const hasSubtotal = !!order && Number.isFinite(subtotal);
      // What the discount takes off, for the approver to read (display only;
      // the order routes compute and apply the real one). Unknown for a
      // percentage on a new sale the server hasn't priced yet.
      const amount =
        r.discountType === 'fixed'
          ? value
          : hasSubtotal
            ? new Prisma.Decimal(subtotal)
                .times(value)
                .dividedBy(100)
                .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
                .toNumber()
            : null;
      return {
        id: r.id,
        action: 'discount' as const,
        discount: {
          type: r.discountType as 'percentage' | 'fixed',
          value,
          amount,
        },
        requestedBy: {
          userId: r.requestedByUserId,
          name: nameOf.get(r.requestedByUserId) ?? null,
        },
        // Server values of the bound order only; a new sale has none yet.
        order: order
          ? {
              id: order.id,
              orderNumber: order.orderNumber,
              subtotal: hasSubtotal ? subtotal : null,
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
      where: { id: requestId, restaurantId: businessId },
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
    const methods = reauthMethodsFor(approver.userId, evidence, now);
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

    // R-N13: a daily cap per approver limits what a phished phone can do.
    const today = await this.prisma.managerApprovalRequest.count({
      where: {
        restaurantId: businessId,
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

    const decided = await this.prisma.$transaction(async (tx) => {
      if (row.orderId) await this.loadOpenOrder(tx, businessId, row.orderId);
      const won = await tx.managerApprovalRequest.updateMany({
        where: {
          id: row.id,
          restaurantId: businessId,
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
        where: { id: row.id, restaurantId: businessId },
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
        discountType: row.discountType,
        discountValue: Number(row.discountValue),
        via,
        ...(deviceId && { deviceId }),
        ...(row.orderId && { orderId: row.orderId }),
      },
      context,
    );
    this.changed(businessId, row.id, 'approved');
    return { id: row.id, status: 'approved' as const, decidedAt: now };
  }

  /** Deny from a phone. No re-auth: denying can only take a discount away. */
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
        restaurantId: businessId,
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
        where: { id: row.id, restaurantId: businessId },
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
