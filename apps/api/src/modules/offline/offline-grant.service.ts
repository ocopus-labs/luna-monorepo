import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CLIENT_CHANNELS,
  OFFLINE_GRANT_ISSUER,
  OFFLINE_GRANT_TYPE,
  OFFLINE_MAX_PIN_USERS_PER_DEVICE,
  financialYearStartFor,
  isDeviceMode,
  isOfflineGrantRole,
  nextDeviceCode,
  offlineCapsFor,
  offlineGrantLimitsOf,
  offlineSettingsOf,
  settingsVersionOf,
  cashDrawerRequired,
  type OfflineGrantClaims,
  type OfflineGrantStaff,
  type OfflineSettings,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { RequestDevice } from 'src/lib/auth/device-auth';
import {
  signOfflineGrant,
  type OfflineGrantKeyring,
} from 'src/lib/auth/offline-grant-keys';
import { isBusinessBlocked, type UserSession } from 'src/lib/common';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
// From its file, not the barrel: specs stub 'src/lib/common'.
import { isUniqueViolation } from 'src/lib/common/utils/idempotency.util';
import {
  resolveBusinessMembership,
  resolveBusinessRoles,
  type MembershipPrisma,
} from 'src/lib/common/utils/business-membership.util';
import type {
  DevicePinUserRemovedResponseDto,
  DevicePinUserResponseDto,
  OfflineGrantKeysResponseDto,
  OfflineGrantResponseDto,
} from './dto';

/** DI token for the signing keyring (env-loaded; tests inject their own). */
export { OFFLINE_GRANT_KEYRING } from 'src/lib/auth/offline-grant-keys';
import { OFFLINE_GRANT_KEYRING } from 'src/lib/auth/offline-grant-keys';

/**
 * What the grant request says about itself beyond the device signature
 * (OFF-04b): the business a personal device asks for, and the app build
 * header (`x-ocopus-client`) its native shell sends.
 */
export interface OfflineGrantRequest {
  businessId?: string | null;
  client?: string | null;
}

/** OFF-04b: on their own device, only MANAGER and above sell offline. */
export function isPersonalOfflineRole(
  role: string | null | undefined,
): boolean {
  return (
    isOfflineGrantRole(role) &&
    getRoleRank(role) >= getRoleRank(USER_ROLES.MANAGER)
  );
}

/**
 * The app build header names a native shell (never a browser or the PWA).
 * Defence in depth beside the client gate: a header is not proof, but every
 * command is still signed by the device key and checked again at replay.
 */
export function isNativeClient(header: string | null | undefined): boolean {
  if (typeof header !== 'string') return false;
  const channel = header.split('/')[0]?.trim().toLowerCase() ?? '';
  return (CLIENT_CHANNELS as readonly string[]).includes(channel);
}

/** Who did it, from where (audit rows). */
export interface OfflineAuditContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

const NAME_MAX = 60;

/**
 * The offline grant (OFF-02b, offline-write-brief §6, BE-TAURI-04).
 *
 * Every route here is called by the app on a **shared** device: the request
 * carries the device signature (verified by the device middleware, which
 * already refuses a revoked device) and the bearer session of whoever is
 * signed in on it, bound to that same device. The grant is per device: it
 * lists the people who set a device PIN there (`device_pin_users`) and are
 * still active members with a role that may work offline, each with caps from
 * their role and the owner's offline settings. Refused for personal devices,
 * revoked devices, suspended or deleted businesses, a business that turned
 * offline off, and callers without an offline role.
 *
 * Every query is scoped to the device's own business (`device.businessId`,
 * never a client-supplied id).
 */
@Injectable()
export class OfflineGrantService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OFFLINE_GRANT_KEYRING)
    private readonly keyring: OfflineGrantKeyring,
  ) {}

  /** The public keys apps verify grants with (no secrets). */
  publishedKeys(): OfflineGrantKeysResponseDto {
    const activeKid = this.keyring.signing?.kid ?? null;
    return {
      keys: this.keyring.published.map((k) => ({
        ...k,
        active: k.kid === activeKid,
      })),
    };
  }

  async issue(
    deviceId: string,
    device: RequestDevice | null,
    session: UserSession,
    now: Date = new Date(),
    request: OfflineGrantRequest = {},
  ): Promise<OfflineGrantResponseDto> {
    if (device?.kind === 'personal') {
      return this.issuePersonal(deviceId, device, session, now, request);
    }
    const { businessId } = this.assertSharedDevice(deviceId, device, session);
    const signing = this.keyring.signing;
    if (!signing) {
      throw new HttpException(
        {
          code: 'OFFLINE_GRANT_UNAVAILABLE',
          message:
            'Offline mode is not available right now. Online use is unaffected.',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const [row, business] = await Promise.all([
      this.prisma.device.findFirst({
        where: { id: deviceId, businessId, kind: 'shared' },
        select: {
          id: true,
          mode: true,
          seriesCode: true,
          revokedAt: true,
          wipeRequestedAt: true,
        },
      }),
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: {
          status: true,
          timezone: true,
          currency: true,
          settings: true,
          address: true,
        },
      }),
    ]);
    if (!row) throw DEVICE_NOT_FOUND();
    if (row.revokedAt) throw DEVICE_REVOKED(!!row.wipeRequestedAt);
    assertBusinessUsable(business?.status);
    await this.assertCallerMayWorkOffline(session.user.id, businessId);

    const settings = offlineSettingsOf(business.settings, business.currency);
    if (!settings.enabled) {
      throw new ForbiddenException({
        code: 'OFFLINE_GRANT_DISABLED',
        message: 'Offline selling is turned off for this business.',
      });
    }

    const [staff, menu, deviceCode] = await Promise.all([
      this.grantStaff(businessId, deviceId, settings),
      this.prisma.catalogHead.findFirst({
        where: { businessId },
        orderBy: { createdAt: 'asc' },
        select: { revision: true },
      }),
      this.ensureDeviceCode(businessId, deviceId, row.seriesCode),
    ]);
    return this.sign(now, signing, session.user.id, {
      deviceId,
      businessId,
      business,
      settings,
      staff,
      menuRevision: menu?.revision ?? 0,
      deviceCode,
      mode: isDeviceMode(row.mode) ? row.mode : 'counter',
    });
  }

  /**
   * OFF-04b (offline-write-brief §2.1, user decision 2026-10-16): an owner's
   * or manager's **own** device in the apps sells offline like a till. The
   * device must be registered to the caller, signed by its key, with a
   * session made on it, from a native shell (`x-ocopus-client`), and the
   * caller must be MANAGER+ in the business they name, which has offline on.
   * The grant lists only that person, with their role's caps; same window,
   * limits, signing and replay checks as a shared device. No device code (a
   * personal device can serve several businesses and codes are per business):
   * its offline orders carry no local reference or call label.
   */
  private async issuePersonal(
    deviceId: string,
    device: RequestDevice,
    session: UserSession,
    now: Date,
    request: OfflineGrantRequest,
  ): Promise<OfflineGrantResponseDto> {
    const userId = session.user.id;
    const ineligible = (message: string) =>
      new ForbiddenException({
        code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE',
        message,
      });
    if (device.id !== deviceId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'A device can only ask for itself.',
      });
    }
    if (device.userId !== userId) {
      throw ineligible('This device belongs to someone else.');
    }
    if (session.session?.impersonatedBy) {
      throw new ForbiddenException({
        code: 'OFFLINE_ROLE_INELIGIBLE',
        message: 'A support session can’t work offline.',
      });
    }
    if (session.session?.deviceId !== device.id) {
      throw new ForbiddenException({
        code: 'DEVICE_SIGN_IN_FORBIDDEN',
        message: 'Sign in on this device first.',
      });
    }
    if (!isNativeClient(request.client)) {
      throw ineligible('Offline selling works only in the app.');
    }
    const businessId =
      typeof request.businessId === 'string' ? request.businessId.trim() : '';
    if (!businessId) {
      throw ineligible('Say which business this device sells offline for.');
    }
    const signing = this.keyring.signing;
    if (!signing) {
      throw new HttpException(
        {
          code: 'OFFLINE_GRANT_UNAVAILABLE',
          message:
            'Offline mode is not available right now. Online use is unaffected.',
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const row = await this.prisma.device.findFirst({
      where: { id: deviceId, kind: 'personal', userId },
      select: { id: true, revokedAt: true, wipeRequestedAt: true },
    });
    if (!row) throw DEVICE_NOT_FOUND();
    if (row.revokedAt) throw DEVICE_REVOKED(!!row.wipeRequestedAt);
    // Fresh (uncached) membership first: a stranger learns nothing about the
    // business, and a demotion takes effect on the next grant.
    const membership = await resolveBusinessMembership(
      this.prisma,
      userId,
      businessId,
    );
    if (!membership) {
      throw new ForbiddenException({
        code: 'BUSINESS_ACCESS_DENIED',
        message: 'You do not have access to this business',
      });
    }
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: {
        status: true,
        timezone: true,
        currency: true,
        settings: true,
        address: true,
      },
    });
    assertBusinessUsable(business?.status);
    if (!isPersonalOfflineRole(membership.role)) {
      throw new ForbiddenException({
        code: 'OFFLINE_ROLE_INELIGIBLE',
        message:
          'On your own device, only owners and managers can sell offline.',
      });
    }
    // Access through a franchise alone (no member row here): replay checks
    // membership against the member row, so every offline sale would be
    // rejected at sync. Refused up front instead of taking money that can't land.
    if (membership.franchiseAccess && !membership.id) {
      throw new ForbiddenException({
        code: 'OFFLINE_ROLE_INELIGIBLE',
        message:
          'Offline selling needs you to be a member of this business, not only of its franchise.',
      });
    }
    const settings = offlineSettingsOf(business.settings, business.currency);
    if (!settings.enabled) {
      throw new ForbiddenException({
        code: 'OFFLINE_GRANT_DISABLED',
        message: 'Offline selling is turned off for this business.',
      });
    }
    const caps = offlineCapsFor(membership.role, settings);
    if (!caps) {
      throw new ForbiddenException({
        code: 'OFFLINE_ROLE_INELIGIBLE',
        message: 'Your role can’t work offline.',
      });
    }
    const [user, menu] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      }),
      this.prisma.catalogHead.findFirst({
        where: { businessId },
        orderBy: { createdAt: 'asc' },
        select: { revision: true },
      }),
    ]);
    const staff: OfflineGrantStaff[] = [
      {
        uid: userId,
        name: displayName(user?.name),
        role: membership.role as OfflineGrantStaff['role'],
        caps,
      },
    ];
    return this.sign(now, signing, userId, {
      deviceId,
      businessId,
      business,
      settings,
      staff,
      menuRevision: menu?.revision ?? 0,
      deviceCode: null,
      mode: 'counter',
    });
  }

  /** Sign the claims and record the grant (replay reads the stored claims). */
  private async sign(
    now: Date,
    signing: NonNullable<OfflineGrantKeyring['signing']>,
    issuedTo: string,
    g: {
      deviceId: string;
      businessId: string;
      business: {
        timezone: string | null;
        currency: string | null;
        settings: unknown;
        address: unknown;
      };
      settings: OfflineSettings;
      staff: OfflineGrantStaff[];
      menuRevision: number;
      deviceCode: string | null;
      mode: OfflineGrantClaims['device']['mode'];
    },
  ): Promise<OfflineGrantResponseDto> {
    const { deviceId, businessId, business, settings, staff } = g;
    const currency = business.currency || 'INR';
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + settings.windowHours * 3600;
    const claims: OfflineGrantClaims = {
      iss: OFFLINE_GRANT_ISSUER,
      typ: OFFLINE_GRANT_TYPE,
      jti: randomUUID(),
      sub: deviceId,
      bid: businessId,
      iat,
      nbf: iat,
      exp,
      srv: now.toISOString(),
      deviceCode: g.deviceCode,
      tz: business.timezone || 'UTC',
      fyStart: fyStartOf(business),
      menuRevision: g.menuRevision,
      taxVersion: settingsVersionOf(business.settings, 'tax'),
      staff,
      device: { mode: g.mode },
      // CQ-3: the till warns about offline cash taken with no drawer open.
      limits: offlineGrantLimitsOf(
        settings,
        currency,
        cashDrawerRequired(business.settings),
      ),
    };
    const grant = signOfflineGrant(claims, signing);
    const issuedAt = new Date(iat * 1000);
    const expiresAt = new Date(exp * 1000);
    await this.prisma.offlineGrant.create({
      data: {
        id: claims.jti,
        businessId,
        deviceId,
        issuedTo,
        kid: signing.kid,
        issuedAt,
        expiresAt,
        claims: claims as object,
      },
    });
    return {
      grant,
      grantId: claims.jti,
      kid: signing.kid,
      issuedAt: issuedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      serverTime: now.toISOString(),
      staffCount: staff.length,
    };
  }

  /**
   * Record that the signed-in person set a device PIN on this device (the
   * PIN stays on the device). Idempotent: setting it again moves `setAt`.
   */
  async registerPin(
    deviceId: string,
    device: RequestDevice | null,
    session: UserSession,
    ctx: OfflineAuditContext = {},
    now: Date = new Date(),
  ): Promise<DevicePinUserResponseDto> {
    const { businessId } = this.assertSharedDevice(deviceId, device, session);
    const userId = session.user.id;
    await this.assertLiveDevice(deviceId, businessId);
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { status: true },
    });
    assertBusinessUsable(business?.status);
    await this.assertCallerMayWorkOffline(userId, businessId);

    const row = await this.prisma.$transaction(async (tx) => {
      const others = await tx.devicePinUser.count({
        where: { deviceId, businessId, userId: { not: userId } },
      });
      if (others >= OFFLINE_MAX_PIN_USERS_PER_DEVICE) {
        throw new ConflictException({
          code: 'DEVICE_PIN_USER_LIMIT',
          message: `This device already has ${OFFLINE_MAX_PIN_USERS_PER_DEVICE} people with a device PIN.`,
        });
      }
      const saved = await tx.devicePinUser.upsert({
        where: { deviceId_userId: { deviceId, userId } },
        create: { deviceId, userId, businessId, setAt: now },
        update: { businessId, setAt: now },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'device.pin_registered',
          resource: 'device',
          resourceId: deviceId,
          details: {},
          ipAddress: ctx.ipAddress ?? undefined,
          userAgent: ctx.userAgent ?? undefined,
        },
      });
      return saved;
    });
    return { deviceId, userId, setAt: row.setAt.toISOString() };
  }

  /**
   * The signed-in person removed their device PIN (sign-out without "keep my
   * PIN", brief §13.3). Any role, so a person can always take themselves
   * off. (A revoked device never gets here: the device middleware answers
   * 401 first; its leftover rows are harmless since it gets no grant.)
   */
  async removePin(
    deviceId: string,
    device: RequestDevice | null,
    session: UserSession,
    ctx: OfflineAuditContext = {},
  ): Promise<DevicePinUserRemovedResponseDto> {
    const { businessId } = this.assertSharedDevice(deviceId, device, session);
    const userId = session.user.id;
    const removed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.devicePinUser.deleteMany({
        where: { deviceId, userId, businessId },
      });
      if (count > 0) {
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'device.pin_removed',
            resource: 'device',
            resourceId: deviceId,
            details: {},
            ipAddress: ctx.ipAddress ?? undefined,
            userAgent: ctx.userAgent ?? undefined,
          },
        });
      }
      return count > 0;
    });
    return { deviceId, removed };
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /**
   * The request must be signed by this very device, which must be a shared
   * device of a business, with a session created on it (no support session).
   */
  private assertSharedDevice(
    deviceId: string,
    device: RequestDevice | null,
    session: UserSession,
  ): { businessId: string } {
    if (!device) {
      throw new UnauthorizedException({
        code: 'DEVICE_SIGNATURE_INVALID',
        message: 'Sign the request with the device key.',
      });
    }
    if (device.id !== deviceId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'A device can only ask for itself.',
      });
    }
    if (device.kind !== 'shared' || !device.businessId) {
      throw new ForbiddenException({
        code: 'OFFLINE_GRANT_DEVICE_INELIGIBLE',
        message: 'Only a shared device paired to a business can work offline.',
      });
    }
    if (session.session?.impersonatedBy) {
      throw new ForbiddenException({
        code: 'OFFLINE_ROLE_INELIGIBLE',
        message: 'A support session can’t work offline.',
      });
    }
    if (session.session?.deviceId !== device.id) {
      throw new ForbiddenException({
        code: 'DEVICE_SIGN_IN_FORBIDDEN',
        message: 'Sign in on this device first.',
      });
    }
    return { businessId: device.businessId };
  }

  private async assertLiveDevice(
    deviceId: string,
    businessId: string,
  ): Promise<void> {
    const row = await this.prisma.device.findFirst({
      where: { id: deviceId, businessId, kind: 'shared' },
      select: { revokedAt: true, wipeRequestedAt: true },
    });
    if (!row) throw DEVICE_NOT_FOUND();
    if (row.revokedAt) throw DEVICE_REVOKED(!!row.wipeRequestedAt);
  }

  /** Fresh (uncached) membership: a demotion takes effect on the next grant. */
  private async assertCallerMayWorkOffline(
    userId: string,
    businessId: string,
  ): Promise<void> {
    const membership = await resolveBusinessMembership(
      this.prisma,
      userId,
      businessId,
    );
    if (!membership) {
      throw new ForbiddenException({
        code: 'BUSINESS_ACCESS_DENIED',
        message: 'You do not have access to this business',
      });
    }
    if (!isOfflineGrantRole(membership.role)) {
      throw new ForbiddenException({
        code: 'OFFLINE_ROLE_INELIGIBLE',
        message: 'Your role can’t work offline.',
      });
    }
  }

  /**
   * Everyone with a device PIN on this device who is still an active member
   * with an offline role, with their caps. Removed, suspended, banned or
   * demoted-to-accountant people drop out on the next grant. Display names
   * only (no email or phone); sorted by id so the grant is stable.
   */
  /**
   * The device's code (OFF-04, offline-write-brief §7.1): assigned the first
   * time it gets a grant, never reused (`series_code` is unique per business
   * and stays on a revoked row). It prefixes the till's local references
   * (`A-0042`) and call labels (`A12`), so two tills never call the same
   * number. A lost race on the unique key reads the next free one; after
   * three tries (or with every code taken) the grant goes out without one.
   */
  private async ensureDeviceCode(
    businessId: string,
    deviceId: string,
    current: string | null,
  ): Promise<string | null> {
    const have = current?.trim();
    if (have) return have;
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = await this.prisma.device.findMany({
        where: { businessId, seriesCode: { not: null } },
        select: { seriesCode: true },
      });
      const code = nextDeviceCode(rows.map((r) => r.seriesCode ?? ''));
      if (!code) return null;
      try {
        const res = await this.prisma.device.updateMany({
          where: { id: deviceId, businessId, seriesCode: null },
          data: { seriesCode: code },
        });
        if (res.count === 1) return code;
        // Another request gave this device its code first.
        const again = await this.prisma.device.findFirst({
          where: { id: deviceId, businessId },
          select: { seriesCode: true },
        });
        return again?.seriesCode?.trim() || null;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
    return null;
  }

  private async grantStaff(
    businessId: string,
    deviceId: string,
    settings: OfflineSettings,
  ): Promise<OfflineGrantStaff[]> {
    const pins = await this.prisma.devicePinUser.findMany({
      where: { deviceId, businessId },
      select: { userId: true },
      orderBy: { setAt: 'desc' },
      take: OFFLINE_MAX_PIN_USERS_PER_DEVICE,
    });
    if (pins.length === 0) return [];
    const ids = pins.map((p) => p.userId);
    const [roles, users] = await Promise.all([
      resolveBusinessRoles(
        this.prisma as unknown as MembershipPrisma,
        businessId,
        ids,
      ),
      this.prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      }),
    ]);
    const names = new Map(users.map((u) => [u.id, u.name]));
    const staff: OfflineGrantStaff[] = [];
    for (const uid of ids) {
      const role = roles.get(uid);
      if (!role || !isOfflineGrantRole(role)) continue;
      const caps = offlineCapsFor(role, settings);
      if (!caps) continue;
      staff.push({ uid, name: displayName(names.get(uid)), role, caps });
    }
    return staff.sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  }
}

/** The FY start month invoices are numbered with (same rule as `resolveTaxSettings`). */
function fyStartOf(business: {
  settings: unknown;
  currency: string | null;
  address: unknown;
}): number {
  const rec = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  const tax = rec(rec(business.settings).tax);
  const country = rec(business.address).country;
  return financialYearStartFor(tax.financialYearStart, {
    country: typeof country === 'string' ? country : null,
    currency: business.currency,
    taxRegime: typeof tax.regime === 'string' ? tax.regime : null,
  });
}

function displayName(name: string | null | undefined): string {
  const clean = (name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  // A profile name that is really an email address or a phone number would
  // put contact details on every device in the outlet: show the fallback.
  // Any separators (spaces, dots, slashes): seven digits or more is a number.
  if (!clean || clean.includes('@') || clean.replace(/\D/g, '').length >= 7) {
    return 'Team member';
  }
  return clean.slice(0, NAME_MAX);
}

function assertBusinessUsable(status: string | null | undefined): void {
  if (!status) {
    throw new ForbiddenException({
      code: 'BUSINESS_DELETED',
      message: 'This business has been deleted.',
    });
  }
  if (!isBusinessBlocked(status)) return;
  if (status === 'suspended') {
    throw new ForbiddenException({
      code: 'BUSINESS_SUSPENDED',
      message:
        'This business has been suspended. Contact support to restore access.',
    });
  }
  throw new ForbiddenException({
    code: 'BUSINESS_DELETED',
    message: 'This business has been deleted.',
  });
}

function DEVICE_NOT_FOUND() {
  return new NotFoundException({
    code: 'DEVICE_NOT_FOUND',
    message: 'No such device in this business.',
  });
}

function DEVICE_REVOKED(wipe: boolean) {
  return new UnauthorizedException({
    code: 'DEVICE_REVOKED',
    message:
      'This device was removed from the business. Pair it again to use it.',
    details: { wipe },
  });
}
