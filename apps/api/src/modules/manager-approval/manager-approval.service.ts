import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService, type AuditContext } from 'src/lib/common';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { isWeakPin, manageRefusal } from '@ocopus/domain';
import { franchiseRoleForBusiness } from 'src/lib/common/utils/business-membership.util';
import type {
  KioskExitApprovalDto,
  RequestManagerApprovalDto,
  SetManagerPinDto,
} from './dto';
import {
  APPROVAL_TTL_MS,
  voidApprovalColumns,
  hashPin,
  newApprovalToken,
  verifyPin,
} from './manager-approval.tokens';

/** Wrong PINs in a row before the PIN locks. */
export const PIN_MAX_ATTEMPTS = 5;
/** How long a locked PIN stays locked. */
export const PIN_LOCK_MS = 15 * 60 * 1000;

const isManagerOrAbove = (role: string) =>
  getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER);

/**
 * Manager PIN approval at the till (BE-POS-03, decision 2026-10-06).
 *
 * A manager (or owner) with a membership at this location sets a PIN. When a
 * cashier needs a discount above the STAFF cap, the manager enters it on the
 * cashier's device; a correct PIN issues a two-minute, single-use token bound
 * to this business, the manager, the cashier and the exact discount. The order
 * routes accept it as `managerApprovalToken` (quote checks, create and
 * apply-discount consume it inside their transaction). Five wrong PINs lock
 * that PIN for 15 minutes. Every set, reset, failure, lock and grant is
 * audited.
 */
@Injectable()
export class ManagerApprovalService {
  private readonly logger = new Logger(ManagerApprovalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
  ) {}

  private static pinInvalid(): ForbiddenException {
    return new ForbiddenException({
      code: 'MANAGER_PIN_INVALID',
      message: 'That PIN is not right.',
    });
  }

  private static pinLocked(lockedUntil: Date): ForbiddenException {
    return new ForbiddenException({
      code: 'MANAGER_PIN_LOCKED',
      message: `Too many wrong PINs. This manager's PIN is locked until ${lockedUntil.toISOString()}.`,
      details: { lockedUntil: lockedUntil.toISOString() },
    });
  }

  /** Set or change the caller's own PIN at this business. */
  async setOwnPin(
    businessId: string,
    userId: string,
    dto: SetManagerPinDto,
    context?: AuditContext,
  ): Promise<{ updatedAt: Date }> {
    const member = await this.prisma.businessUser.findFirst({
      where: { businessId, userId, status: 'active' },
      select: { id: true, role: true },
    });
    if (!member || !isManagerOrAbove(member.role)) {
      throw new ForbiddenException({
        code: 'MANAGER_PIN_NOT_ALLOWED',
        message:
          'Only a manager or owner who is a member of this location can hold a till PIN.',
      });
    }

    if (isWeakPin(dto.pin)) {
      throw new BadRequestException({
        code: 'MANAGER_PIN_WEAK',
        message: 'Choose a less predictable PIN.',
      });
    }

    const existing = await this.prisma.managerPin.findUnique({
      where: { businessUserId: member.id },
    });
    if (existing) {
      if (existing.lockedUntil && existing.lockedUntil > new Date()) {
        throw ManagerApprovalService.pinLocked(existing.lockedUntil);
      }
      // Changing a PIN needs the current one, so an unlocked till left signed
      // in as a manager can't be used to take over their PIN.
      if (
        !dto.currentPin ||
        !(await verifyPin(dto.currentPin, existing.pinHash))
      ) {
        await this.recordFailure(businessId, existing.id, member.id, context);
        throw ManagerApprovalService.pinInvalid();
      }
    }

    const pinHash = await hashPin(dto.pin);
    const saved = await this.prisma.managerPin.upsert({
      where: { businessUserId: member.id },
      create: {
        businessId,
        businessUserId: member.id,
        pinHash,
      },
      update: { pinHash, failedAttempts: 0, lockedUntil: null },
    });
    await this.auditLogService.create(
      businessId,
      userId,
      existing ? 'manager_pin.changed' : 'manager_pin.set',
      'business_user',
      member.id,
      {},
      context,
    );
    return { updatedAt: saved.updatedAt };
  }

  /** The caller's own PIN state here (BE-TEAM-28). Never the hash. */
  async getOwnStatus(businessId: string, userId: string) {
    const member = await this.prisma.businessUser.findFirst({
      where: { businessId, userId, status: 'active' },
      select: { id: true, role: true },
    });
    const pin = member
      ? await this.prisma.managerPin.findFirst({
          where: { businessId, businessUserId: member.id },
          select: { updatedAt: true, lockedUntil: true },
        })
      : null;
    const locked = !!pin?.lockedUntil && pin.lockedUntil > new Date();
    return {
      set: !!pin,
      setAt: pin?.updatedAt ?? null,
      locked,
      lockedUntil: locked ? (pin?.lockedUntil ?? null) : null,
      allowed: !!member && isManagerOrAbove(member.role),
    };
  }

  /**
   * An owner clears a member's PIN (forgotten PIN, or a manager leaving).
   * Never a more senior member's (BE-TEAM-28): a location owner can't clear a
   * franchise owner's PIN.
   */
  async resetPin(
    businessId: string,
    actorUserId: string,
    memberId: string,
    context?: AuditContext,
    actorRole?: string,
  ): Promise<void> {
    if (actorRole) {
      const target = await this.prisma.businessUser.findFirst({
        where: { id: memberId, businessId },
        select: { userId: true, role: true },
      });
      if (target && target.userId !== actorUserId) {
        const franchiseRole = await franchiseRoleForBusiness(
          this.prisma,
          target.userId,
          businessId,
        );
        const refusal = manageRefusal(
          { userId: actorUserId, role: actorRole },
          { userId: target.userId, role: target.role, franchiseRole },
          'status',
        );
        if (refusal === 'TEAM_TARGET_SENIOR') {
          throw new ForbiddenException({
            code: 'TEAM_TARGET_SENIOR',
            message: "You can't reset a more senior member's PIN.",
          });
        }
      }
    }
    const removed = await this.prisma.managerPin.deleteMany({
      where: { businessUserId: memberId, businessId },
    });
    if (removed.count === 0) {
      throw new NotFoundException('This member has no PIN set');
    }
    await this.auditLogService.create(
      businessId,
      actorUserId,
      'manager_pin.reset',
      'business_user',
      memberId,
      {},
      context,
    );
  }

  /**
   * Managers who can approve at this business: active, manager or above, with
   * a PIN. For the cashier's "who is approving?" picker; no hash, no counters.
   */
  async listApprovers(businessId: string) {
    const pins = await this.prisma.managerPin.findMany({
      where: { businessId },
      select: {
        lockedUntil: true,
        businessUser: {
          select: {
            id: true,
            role: true,
            status: true,
            businessId: true,
            user: { select: { name: true } },
          },
        },
      },
    });
    const now = new Date();
    return pins
      .filter(
        (p) =>
          p.businessUser.businessId === businessId &&
          p.businessUser.status === 'active' &&
          isManagerOrAbove(p.businessUser.role),
      )
      .map((p) => ({
        memberId: p.businessUser.id,
        name: p.businessUser.user?.name ?? null,
        role: p.businessUser.role,
        locked: !!p.lockedUntil && p.lockedUntil > now,
      }));
  }

  /**
   * The approver's PIN row for this business, refusing an unknown member, no
   * PIN, an inactive or below-manager member (all with the wrong-PIN answer,
   * so the endpoint can't be used to probe who holds one) and a locked PIN.
   */
  private async loadApprover(businessId: string, approverMemberId: string) {
    const pin = await this.prisma.managerPin.findFirst({
      where: { businessUserId: approverMemberId, businessId },
      include: {
        businessUser: {
          select: {
            id: true,
            userId: true,
            role: true,
            status: true,
            businessId: true,
            user: { select: { name: true } },
          },
        },
      },
    });
    if (
      !pin ||
      pin.businessUser.businessId !== businessId ||
      pin.businessUser.status !== 'active' ||
      !isManagerOrAbove(pin.businessUser.role)
    ) {
      throw ManagerApprovalService.pinInvalid();
    }
    if (pin.lockedUntil && pin.lockedUntil > new Date()) {
      throw ManagerApprovalService.pinLocked(pin.lockedUntil);
    }
    return pin;
  }

  /** Check the typed PIN: a wrong one is counted (and may lock); a right one clears the count. */
  private async confirmPin(
    businessId: string,
    pin: { id: string; pinHash: string; failedAttempts: number },
    memberId: string,
    typed: string,
    requestedByUserId: string,
    context?: AuditContext,
  ): Promise<void> {
    if (!(await verifyPin(typed, pin.pinHash))) {
      await this.recordFailure(
        businessId,
        pin.id,
        memberId,
        context,
        requestedByUserId,
      );
      throw ManagerApprovalService.pinInvalid();
    }
    if (pin.failedAttempts > 0) {
      await this.prisma.managerPin.updateMany({
        where: { id: pin.id, businessId },
        data: { failedAttempts: 0 },
      });
    }
  }

  /** Verify a manager's PIN and issue a single-use approval token. */
  async approve(
    businessId: string,
    requestedByUserId: string,
    dto: RequestManagerApprovalDto,
    context?: AuditContext,
  ) {
    const action = dto.action ?? 'discount';
    // An order action is bound to its order; a discount to its exact value.
    if (action === 'discount' ? !dto.discount : !dto.orderId) {
      throw new BadRequestException(
        action === 'discount'
          ? 'discount is required'
          : 'orderId is required for this approval',
      );
    }
    assertLineFields(action, dto);
    const pin = await this.loadApprover(businessId, dto.approverMemberId);

    if (dto.orderId) {
      const order = await this.prisma.order.findFirst({
        where: { id: dto.orderId, businessId },
        select: { id: true, items: true },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (dto.itemId) assertApprovableLine(order.items, dto);
    }

    await this.confirmPin(
      businessId,
      pin,
      pin.businessUser.id,
      dto.pin,
      requestedByUserId,
      context,
    );

    const { token, tokenHash } = newApprovalToken();
    const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS);
    const approval = await this.prisma.managerApproval.create({
      data: {
        businessId,
        approverMemberId: pin.businessUser.id,
        approverUserId: pin.businessUser.userId,
        requestedByUserId,
        action,
        ...(action === 'discount' && dto.discount
          ? {
              discountType: dto.discount.type,
              discountValue: dto.discount.value,
            }
          : voidApprovalColumns(dto.quantity)),
        orderId: dto.orderId ?? null,
        itemId: dto.itemId ?? null,
        tokenHash,
        expiresAt,
      },
    });
    await this.auditLogService.create(
      businessId,
      pin.businessUser.userId,
      'manager_approval.granted',
      'manager_approval',
      approval.id,
      {
        requestedBy: requestedByUserId,
        action,
        ...(action === 'discount' &&
          dto.discount && {
            discountType: dto.discount.type,
            discountValue: dto.discount.value,
          }),
        ...(dto.orderId && { orderId: dto.orderId }),
        ...(dto.itemId && { itemId: dto.itemId }),
        ...(dto.quantity !== undefined && { quantity: dto.quantity }),
      },
      context,
    );

    return {
      approvalToken: token,
      expiresAt,
      approver: {
        memberId: pin.businessUser.id,
        name: pin.businessUser.user?.name ?? null,
      },
    };
  }

  /**
   * Leaving kiosk on a shared device (NAT-06, native-apps-brief §4.6: exit is
   * PIN-gated, MANAGER+, audited). The same PIN, picker, lockout and audit
   * trail as a discount approval; nothing is issued, because the device
   * itself stops the lock once this answers. `device` is the signed device
   * making the request, recorded only when it is this business's own.
   */
  async approveKioskExit(
    businessId: string,
    requestedByUserId: string,
    dto: KioskExitApprovalDto,
    device: { id: string; businessId: string | null; kind: string } | null,
    context?: AuditContext,
  ) {
    const pin = await this.loadApprover(businessId, dto.approverMemberId);
    await this.confirmPin(
      businessId,
      pin,
      pin.businessUser.id,
      dto.pin,
      requestedByUserId,
      context,
    );
    const deviceId =
      device && device.kind === 'shared' && device.businessId === businessId
        ? device.id
        : null;
    await this.auditLogService.create(
      businessId,
      pin.businessUser.userId,
      'device.kiosk_exit_approved',
      deviceId ? 'device' : 'business_user',
      deviceId ?? pin.businessUser.id,
      { requestedBy: requestedByUserId, approverMemberId: pin.businessUser.id },
      context,
    );
    return {
      approvedAt: new Date(),
      approver: {
        memberId: pin.businessUser.id,
        name: pin.businessUser.user?.name ?? null,
      },
    };
  }

  /**
   * Count a wrong PIN; the fifth in a row locks it. The increment is atomic,
   * so parallel guesses can't each see "4 so far" and slip past the lock.
   */
  private async recordFailure(
    businessId: string,
    pinId: string,
    memberId: string,
    context?: AuditContext,
    attemptedBy?: string,
  ): Promise<void> {
    const updated = await this.prisma.managerPin.update({
      where: { id: pinId, businessId },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    });
    const locked = updated.failedAttempts >= PIN_MAX_ATTEMPTS;
    if (locked) {
      const lockedUntil = new Date(Date.now() + PIN_LOCK_MS);
      await this.prisma.managerPin.updateMany({
        where: { id: pinId, businessId },
        data: { lockedUntil, failedAttempts: 0 },
      });
      this.logger.warn(`Manager PIN ${memberId} locked at ${businessId}`);
    }
    await this.auditLogService.create(
      businessId,
      attemptedBy ?? null,
      locked ? 'manager_pin.locked' : 'manager_pin.failed',
      'business_user',
      memberId,
      { attempts: updated.failedAttempts },
      context,
    );
  }
}

/**
 * The line a `void_after_kot` names is on the order, and a part (CQ-8) is
 * fewer than the line holds.
 */
export function assertApprovableLine(
  items: unknown,
  dto: Pick<RequestManagerApprovalDto, 'itemId' | 'quantity'>,
): void {
  const line = ((items ?? []) as Array<{ id?: string; quantity?: number }>)
    .filter(Boolean)
    .find((i) => i.id === dto.itemId);
  if (!line) throw new NotFoundException('Order item not found');
  if (dto.quantity !== undefined && dto.quantity >= Number(line.quantity)) {
    throw new BadRequestException(
      'quantity must be fewer than the line holds; approve the whole line instead',
    );
  }
}

/**
 * A void is approved for one line (CQ-8: and for part of it, a quantity);
 * nothing else names a line or a quantity.
 */
export function assertLineFields(
  action: string,
  dto: Pick<RequestManagerApprovalDto, 'itemId' | 'quantity'>,
): void {
  const isVoid = action === 'void_after_kot';
  if (isVoid !== !!dto.itemId) {
    throw new BadRequestException(
      isVoid
        ? 'itemId is required for this approval'
        : 'itemId is only for a void',
    );
  }
  if (dto.quantity !== undefined && !isVoid) {
    throw new BadRequestException('quantity is only for a void');
  }
}
