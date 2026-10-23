import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { createHash, randomInt } from 'crypto';
import { Prisma, type Device } from '@prisma/client';
import {
  DEVICE_LIMITS,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  devicePairingPayload,
  formatPairingCode,
  normalizePairingCode,
  pairingLink,
  type DeviceKeyAlgorithm,
  type DeviceKind,
  type DeviceMode,
  type DevicePlatform,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  canonicalPublicKey,
  parseDevicePublicKey,
  timestampFresh,
  verifyDeviceSignature,
  type DeviceAuthRecord,
  type DeviceAuthResolver,
  type RequestDevice,
} from 'src/lib/auth/device-auth';
import {
  assertDeviceLimit,
  lockBusinessDevices,
  writePlatformAudit,
} from 'src/lib/billing';
import { isBusinessBlocked, isUniqueViolation } from 'src/lib/common';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { setSocketDeviceResolver } from 'src/lib/common/utils/socket-session.util';
import {
  DEVICE_PAIRED_EVENT,
  DEVICE_REVOKED_EVENT,
  DevicePairedEvent,
  DeviceRevokedEvent,
  emitUsageEvent,
} from 'src/lib/events';
import type {
  CreatePairingCodeDto,
  DeviceDto,
  DeviceHeartbeatResponseDto,
  DeviceHubStatusDto,
  DeviceKeysResponseDto,
  DeviceListResponseDto,
  HubStatusReportDto,
  PairingCodeResponseDto,
  PairingCodeStatusResponseDto,
  PersonalDeviceListResponseDto,
  RegisterDeviceDto,
  RegisterDeviceResponseDto,
  UpdateDeviceDto,
} from './dto';
import { deviceRecordCache } from 'src/lib/auth/device-record-cache';

/** Who did it, from where (audit rows). */
export interface DeviceAuditContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

const DAY_MS = 24 * 60 * 60_000;

export const hashPairingCode = (code: string) =>
  createHash('sha256').update(`ocopus-pairing:${code}`).digest('hex');

export function generatePairingCode(): string {
  let out = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    out += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  }
  return out;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

const PAIRING_INVALID = () =>
  new BadRequestException({
    code: 'PAIRING_CODE_INVALID',
    message:
      'That code is wrong, expired or already used. Ask a manager for a new one.',
  });

const DEVICE_NOT_FOUND = () =>
  new NotFoundException({
    code: 'DEVICE_NOT_FOUND',
    message: 'No such device.',
  });

/**
 * The device registry (TAURI-03, tauri-offline-brief §5.1 BE-TAURI-03,
 * native-apps-brief §7.1).
 *
 * - **Pairing.** A MANAGER+ creates a code (10 minutes, single use, at most 5
 *   waiting per business; only its SHA-256 is stored). The device redeems it
 *   with its public key and a signature over the code, which registers it as
 *   a `shared` device of that business, in the mode the manager chose.
 * - **Management.** MANAGER+ list, rename, change the mode and revoke. Every
 *   query is scoped by `restaurantId`. Revoking ends every session on the
 *   device in the same transaction, then drops its sockets
 *   (`DEVICE_REVOKED_EVENT`); its next request gets 401 `DEVICE_REVOKED`
 *   (with `wipe` when asked).
 * - **Personal devices** (a person's own phone) enrol at sign-in
 *   (`device-bearer.ts`); their owner lists and removes them here.
 *
 * Pair, rename/mode change and revoke are audited (`audit_logs`; personal
 * devices in the platform audit, since they belong to no business).
 */
@Injectable()
export class DeviceService implements DeviceAuthResolver, OnModuleInit {
  private readonly logger = new Logger(DeviceService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  onModuleInit() {
    // Sockets authenticate native apps through the same registry.
    setSocketDeviceResolver(this);
  }

  // ── Auth (middleware + sockets) ────────────────────────────────────────

  /**
   * By id, any business: the id is the identity (the signature proves it).
   * Behind the in-process device cache (perf PR 2, `device-record-cache.ts`):
   * every device write drops the entry on every instance.
   */
  findDevice(id: string): Promise<DeviceAuthRecord | null> {
    return deviceRecordCache.remember(id, () =>
      this.prisma.device.findUnique({
        where: { id },
        select: {
          id: true,
          restaurantId: true,
          userId: true,
          kind: true,
          mode: true,
          publicKey: true,
          keyAlgorithm: true,
          revokedAt: true,
          wipeRequestedAt: true,
        },
      }),
    );
  }

  // ── Pairing ────────────────────────────────────────────────────────────

  async createPairingCode(
    businessId: string,
    userId: string,
    dto: CreatePairingCodeDto,
    ctx: DeviceAuditContext = {},
  ): Promise<PairingCodeResponseDto> {
    const now = new Date();
    const waiting = await this.prisma.devicePairingCode.count({
      where: { restaurantId: businessId, usedAt: null, expiresAt: { gt: now } },
    });
    if (waiting >= DEVICE_LIMITS.maxActivePairingCodes) {
      throw new HttpException(
        {
          code: 'PAIRING_CODE_LIMIT',
          message: `${DEVICE_LIMITS.maxActivePairingCodes} pairing codes are already waiting. Use one or wait 10 minutes.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // Cheap early answer outside the transaction; the authoritative checks
    // (registry cap, plan limit) run again under the device lock below.
    await this.assertBelowCap(this.prisma, businessId);

    const expiresAt = new Date(
      now.getTime() + DEVICE_LIMITS.pairingCodeTtlMinutes * 60_000,
    );
    for (let attempt = 0; ; attempt++) {
      const code = generatePairingCode();
      try {
        const row = await this.prisma.$transaction(async (tx) => {
          // Pricing v3 §3.12: no code while the business is at its plan's
          // device limit (409 DEVICE_LIMIT {used, limit}). Under the lock
          // the claim takes too, so the count can't move under us.
          await lockBusinessDevices(tx, businessId);
          await this.assertBelowCap(tx, businessId);
          await assertDeviceLimit(tx, businessId);
          const created = await tx.devicePairingCode.create({
            data: {
              codeHash: hashPairingCode(code),
              restaurantId: businessId,
              createdBy: userId,
              mode: dto.mode,
              name: dto.name ?? null,
              expiresAt,
            },
          });
          await tx.auditLog.create({
            data: {
              restaurantId: businessId,
              userId,
              action: 'device.pairing_code_created',
              resource: 'device',
              resourceId: null,
              details: {
                pairingCodeId: created.id,
                mode: dto.mode,
                name: dto.name ?? null,
              },
              ipAddress: ctx.ipAddress ?? undefined,
              userAgent: ctx.userAgent ?? undefined,
            },
          });
          return created;
        });
        const formatted = formatPairingCode(code);
        return {
          id: row.id,
          code: formatted,
          // A link, so a phone camera opens the app (App Links) or the
          // web /pair page; the app's /pair screen accepts it pasted too.
          qrValue: pairingLink(primaryFrontendUrl(), formatted),
          mode: row.mode as DeviceMode,
          name: row.name,
          expiresAt: row.expiresAt.toISOString(),
        };
      } catch (err) {
        // A 40-bit collision with a live code: draw again.
        if (attempt < 2 && isUniqueViolation(err)) continue;
        throw err;
      }
    }
  }

  async pairingStatus(
    businessId: string,
    codeId: string,
  ): Promise<PairingCodeStatusResponseDto> {
    const row = await this.prisma.devicePairingCode.findFirst({
      where: { id: codeId, restaurantId: businessId },
    });
    if (!row) throw PAIRING_INVALID();
    let device: DeviceDto | null = null;
    if (row.deviceId) {
      const d = await this.prisma.device.findFirst({
        where: { id: row.deviceId, restaurantId: businessId },
      });
      if (d) [device] = await this.present([d]);
    }
    return {
      id: row.id,
      status: row.usedAt
        ? 'used'
        : row.expiresAt <= new Date()
          ? 'expired'
          : 'pending',
      expiresAt: row.expiresAt.toISOString(),
      device,
    };
  }

  /**
   * Redeem a pairing code. Public: the code plus a signature by the key being
   * registered are the credential. Wrong, expired and used codes all get one
   * answer. The code is consumed by a conditional update, so two devices
   * racing one code can't both register.
   */
  async register(
    dto: RegisterDeviceDto,
    ctx: DeviceAuditContext = {},
    now: Date = new Date(),
  ): Promise<RegisterDeviceResponseDto> {
    const code = normalizePairingCode(dto.code);
    if (!code) throw PAIRING_INVALID();
    const key = parseDevicePublicKey(dto.keyAlgorithm, dto.publicKey);
    if (!key) {
      throw new BadRequestException({
        code: 'DEVICE_KEY_INVALID',
        message: 'The public key is not a valid key of that algorithm.',
      });
    }
    if (
      !timestampFresh(dto.timestamp, now.getTime()) ||
      !verifyDeviceSignature(
        key,
        dto.keyAlgorithm,
        devicePairingPayload({
          code,
          timestamp: dto.timestamp,
          publicKey: dto.publicKey,
        }),
        dto.signature,
      )
    ) {
      throw new UnauthorizedException({
        code: 'DEVICE_SIGNATURE_INVALID',
        message:
          'The device signature does not match. Check the device clock and try again.',
      });
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.devicePairingCode.updateMany({
        where: {
          codeHash: hashPairingCode(code),
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });
      if (consumed.count !== 1) throw PAIRING_INVALID();
      const pairing = await tx.devicePairingCode.findUnique({
        where: { codeHash: hashPairingCode(code) },
      });
      if (!pairing) throw PAIRING_INVALID();
      const business = await tx.restaurant.findUnique({
        where: { id: pairing.restaurantId },
        select: { id: true, name: true, slug: true, type: true, status: true },
      });
      // A suspended or deleted business can't take new devices; same answer.
      if (!business || isBusinessBlocked(business.status))
        throw PAIRING_INVALID();
      // Pricing v3 §3.12: two devices claiming codes at once queue on the
      // business's device lock; the second sees the first's row and gets
      // DEVICE_LIMIT when it was the last place. The code is consumed only
      // if this transaction commits, so a refused device can retry after
      // an upgrade with the same code (until it expires).
      await lockBusinessDevices(tx, business.id);
      await this.assertBelowCap(tx, business.id);
      await assertDeviceLimit(tx, business.id);

      const device = await tx.device.create({
        data: {
          kind: 'shared',
          restaurantId: business.id,
          userId: null,
          mode: pairing.mode,
          name: pairing.name ?? dto.name ?? defaultSharedName(pairing.mode),
          platform: dto.platform,
          publicKey: canonicalPublicKey(key),
          keyAlgorithm: dto.keyAlgorithm,
          appVersion: dto.appVersion ?? null,
          registeredBy: pairing.createdBy,
          lastSeenAt: now,
        },
      });
      await tx.devicePairingCode.update({
        where: { id: pairing.id },
        data: { deviceId: device.id },
      });
      await tx.auditLog.create({
        data: {
          restaurantId: business.id,
          userId: pairing.createdBy,
          action: 'device.paired',
          resource: 'device',
          resourceId: device.id,
          details: {
            pairingCodeId: pairing.id,
            name: device.name,
            mode: device.mode,
            platform: device.platform,
            appVersion: device.appVersion,
          },
          ipAddress: ctx.ipAddress ?? undefined,
          userAgent: ctx.userAgent ?? undefined,
        },
      });
      return { device, business };
    });
    // After commit: business-level usage statistics (PostHog plan §1.7).
    emitUsageEvent(
      this.events,
      DEVICE_PAIRED_EVENT,
      new DevicePairedEvent(result.business.id, result.device.kind),
    );

    const [device] = await this.present([result.device]);
    return {
      device,
      business: {
        id: result.business.id,
        name: result.business.name,
        slug: result.business.slug,
        type: result.business.type,
      },
    };
  }

  // ── Business management (MANAGER+) ─────────────────────────────────────

  async list(
    businessId: string,
    now: Date = new Date(),
  ): Promise<DeviceListResponseDto> {
    const since = new Date(
      now.getTime() - DEVICE_LIMITS.revokedListedDays * DAY_MS,
    );
    const rows = await this.prisma.device.findMany({
      where: {
        restaurantId: businessId,
        kind: 'shared',
        OR: [{ revokedAt: null }, { revokedAt: { gte: since } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const devices = await this.present(rows, now);
    devices.sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt));
    return {
      devices,
      activeCount: devices.filter((d) => !d.revokedAt).length,
      limit: DEVICE_LIMITS.maxSharedDevicesPerBusiness,
    };
  }

  async update(
    businessId: string,
    deviceId: string,
    userId: string,
    dto: UpdateDeviceDto,
    ctx: DeviceAuditContext = {},
  ): Promise<DeviceDto> {
    const device = await this.prisma.$transaction(async (tx) => {
      const before = await tx.device.findFirst({
        where: { id: deviceId, restaurantId: businessId, kind: 'shared' },
      });
      if (!before) throw DEVICE_NOT_FOUND();
      if (before.revokedAt) {
        throw new ConflictException({
          code: 'DEVICE_REVOKED',
          message: 'This device was removed. Pair it again to use it.',
        });
      }
      const data: Prisma.DeviceUpdateInput = {};
      if (dto.name !== undefined && dto.name !== before.name)
        data.name = dto.name;
      if (dto.mode !== undefined && dto.mode !== before.mode)
        data.mode = dto.mode;
      if (Object.keys(data).length === 0) return before;
      const updated = await tx.device.update({
        where: { id: before.id },
        data,
      });
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action:
            data.name !== undefined ? 'device.renamed' : 'device.mode_changed',
          resource: 'device',
          resourceId: before.id,
          details: {
            before: { name: before.name, mode: before.mode },
            after: { name: updated.name, mode: updated.mode },
          },
          ipAddress: ctx.ipAddress ?? undefined,
          userAgent: ctx.userAgent ?? undefined,
        },
      });
      return updated;
    });
    const [out] = await this.present([device]);
    return out;
  }

  /**
   * Revoke: the device row is kept (history, its invoice series later) but
   * every session on it is deleted in the same transaction, and its sockets
   * are dropped right after. Idempotent on an already revoked device
   * (a later `wipe` still sets the wipe flag).
   */
  async revoke(
    businessId: string,
    deviceId: string,
    userId: string,
    wipe: boolean,
    ctx: DeviceAuditContext = {},
    now: Date = new Date(),
  ): Promise<DeviceDto> {
    const device = await this.prisma.$transaction(async (tx) => {
      const before = await tx.device.findFirst({
        where: { id: deviceId, restaurantId: businessId, kind: 'shared' },
      });
      if (!before) throw DEVICE_NOT_FOUND();
      return this.revokeRow(
        tx,
        before,
        userId,
        wipe,
        now,
        async (sessionsEnded) => {
          await tx.auditLog.create({
            data: {
              restaurantId: businessId,
              userId,
              action: 'device.revoked',
              resource: 'device',
              resourceId: before.id,
              details: {
                name: before.name,
                mode: before.mode,
                platform: before.platform,
                wipe,
                sessionsEnded,
                alreadyRevoked: !!before.revokedAt,
                ...(before.isHub && { wasHub: true }),
              },
              ipAddress: ctx.ipAddress ?? undefined,
              userAgent: ctx.userAgent ?? undefined,
            },
          });
        },
      );
    });
    this.dropSockets(device.id, businessId);
    const [out] = await this.present([device]);
    return out;
  }

  private async revokeRow(
    tx: Prisma.TransactionClient,
    before: Device,
    userId: string,
    wipe: boolean,
    now: Date,
    audit: (sessionsEnded: number) => Promise<void>,
  ): Promise<Device> {
    const data: Prisma.DeviceUpdateInput = {};
    if (!before.revokedAt) {
      data.revokedAt = now;
      data.revokedBy = userId;
    }
    if (wipe && !before.wipeRequestedAt) data.wipeRequestedAt = now;
    // LAN-01: a removed device stops being the hub at once.
    if (before.isHub) Object.assign(data, HUB_CLEARED);
    const device =
      Object.keys(data).length > 0
        ? await tx.device.update({ where: { id: before.id }, data })
        : before;
    const ended = await tx.session.deleteMany({
      where: { deviceId: before.id },
    });
    // Its push subscriptions go in the same transaction (NAT-02): a revoked
    // till must not keep showing a business's alerts.
    await tx.pushSubscription.deleteMany({ where: { deviceId: before.id } });
    if (Object.keys(data).length > 0 || ended.count > 0)
      await audit(ended.count);
    return device;
  }

  private dropSockets(deviceId: string, businessId: string | null) {
    try {
      this.events?.emit(
        DEVICE_REVOKED_EVENT,
        new DeviceRevokedEvent(deviceId, businessId),
      );
    } catch (err) {
      this.logger.error(
        `Couldn't drop sockets of revoked device ${deviceId}: ${(err as Error).message}`,
      );
    }
  }

  // ── The device itself ──────────────────────────────────────────────────

  async heartbeat(
    device: RequestDevice,
    appVersion: string | undefined,
    outboxPending?: number,
    now: Date = new Date(),
    hub?: HubStatusReportDto,
  ): Promise<DeviceHeartbeatResponseDto> {
    // LAN-01: only the live hub's own report is kept (scoped to its row and
    // business; any other device's `hub` field is ignored).
    if (hub && device.kind === 'shared' && device.restaurantId) {
      await this.prisma.device.updateMany({
        where: {
          id: device.id,
          restaurantId: device.restaurantId,
          kind: 'shared',
          isHub: true,
          revokedAt: null,
        },
        data: {
          hubStatus: {
            running: hub.running,
            clients: hub.clients,
            replicaAt: hub.replicaAt ?? null,
            mdns: hub.mdns,
            relayed: hub.relayed,
          },
          hubStatusAt: now,
        },
      });
    }
    const row = await this.prisma.device.update({
      where: { id: device.id },
      data: {
        lastSeenAt: now,
        ...(appVersion ? { appVersion } : {}),
        // OFF-06: unsent outbox commands, for the drawer close warning.
        ...(outboxPending !== undefined && {
          outboxPending,
          outboxPendingAt: now,
        }),
      },
    });
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as DeviceKind,
      mode: (row.mode as DeviceMode | null) ?? null,
      businessId: row.restaurantId,
      serverTime: now.toISOString(),
    };
  }

  /**
   * A shared device setting what it opens as (NAT-04), from the app itself.
   * The caller is the device (its signature, checked by the middleware, is
   * the credential; revoked devices never get here). Scoped to the device's
   * own row and its own business; a personal device has no server mode.
   * Audited like a manager's change, with no user (`by: 'device'`).
   */
  async setOwnMode(
    device: RequestDevice,
    mode: DeviceMode,
    ctx: DeviceAuditContext = {},
    now: Date = new Date(),
  ): Promise<DeviceHeartbeatResponseDto> {
    if (device.kind !== 'shared' || !device.restaurantId)
      throw DEVICE_NOT_FOUND();
    const restaurantId = device.restaurantId;
    const row = await this.prisma.$transaction(async (tx) => {
      const before = await tx.device.findFirst({
        where: { id: device.id, restaurantId, kind: 'shared', revokedAt: null },
      });
      if (!before) throw DEVICE_NOT_FOUND();
      if (before.mode === mode) {
        return tx.device.update({
          where: { id: before.id },
          data: { lastSeenAt: now },
        });
      }
      // The same scope on the write, so a revoke landing in between wins.
      const written = await tx.device.updateMany({
        where: { id: before.id, restaurantId, kind: 'shared', revokedAt: null },
        data: { mode, lastSeenAt: now },
      });
      if (written.count !== 1) throw DEVICE_NOT_FOUND();
      const updated = { ...before, mode, lastSeenAt: now };
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: null,
          action: 'device.mode_changed',
          resource: 'device',
          resourceId: before.id,
          details: {
            by: 'device',
            before: { mode: before.mode },
            after: { mode: updated.mode },
          },
          ipAddress: ctx.ipAddress ?? undefined,
          userAgent: ctx.userAgent ?? undefined,
        },
      });
      return updated;
    });
    return {
      id: row.id,
      name: row.name,
      kind: row.kind as DeviceKind,
      mode: (row.mode as DeviceMode | null) ?? null,
      businessId: row.restaurantId,
      serverTime: now.toISOString(),
    };
  }

  // ── LAN hub (LAN-01, offline-write-brief §10) ──────────────────────────

  /**
   * The outlet trust list: this business's shared devices (active, and
   * revoked in the last 30 days so the hub refuses them by name) with their
   * registered public keys and the hub flag. Public keys only.
   */
  async keys(
    businessId: string,
    now: Date,
    /**
     * Pricing v3 §3.8: the business's plan grants `lan-hub`. When it doesn't,
     * no device is listed as the hub, so tills stop following it and fall
     * back to the cloud and their own offline outbox (the flag itself is
     * cleared by the grace trim; relays of commands a hub already holds are
     * still accepted, see `SyncService.assertHub`).
     */
    opts: { hubAllowed: boolean },
  ): Promise<DeviceKeysResponseDto> {
    const since = new Date(
      now.getTime() - DEVICE_LIMITS.revokedListedDays * DAY_MS,
    );
    const rows = await this.prisma.device.findMany({
      where: {
        restaurantId: businessId,
        kind: 'shared',
        OR: [{ revokedAt: null }, { revokedAt: { gte: since } }],
      },
      select: {
        id: true,
        name: true,
        mode: true,
        platform: true,
        publicKey: true,
        keyAlgorithm: true,
        isHub: true,
        revokedAt: true,
      },
      // Active devices first (at most 50), so a cap never hides one.
      orderBy: [
        { revokedAt: { sort: 'asc', nulls: 'first' } },
        { createdAt: 'asc' },
      ],
      take: 200,
    });
    const devices = rows.map((r) => ({
      id: r.id,
      name: r.name,
      mode: (r.mode as DeviceMode | null) ?? null,
      platform: r.platform as DevicePlatform,
      publicKey: r.publicKey,
      keyAlgorithm: r.keyAlgorithm as DeviceKeyAlgorithm,
      isHub: opts.hubAllowed && r.isHub && !r.revokedAt,
      revoked: !!r.revokedAt,
    }));
    return {
      devices,
      hubDeviceId: devices.find((d) => d.isHub)?.id ?? null,
      fetchedAt: now.toISOString(),
    };
  }

  /**
   * Make a shared Windows device the outlet hub (manual, single hub, D17).
   * Designating another device moves the role: the previous hub is cleared
   * in the same transaction. Idempotent on the current hub. A concurrent
   * designation loses on `devices_one_hub_per_business` and gets a 409.
   */
  async designateHub(
    businessId: string,
    deviceId: string,
    userId: string,
    ctx: DeviceAuditContext = {},
    now: Date = new Date(),
  ): Promise<DeviceDto> {
    let device: Device;
    try {
      device = await this.prisma.$transaction(async (tx) => {
        const target = await tx.device.findFirst({
          where: { id: deviceId, restaurantId: businessId, kind: 'shared' },
        });
        if (!target) throw DEVICE_NOT_FOUND();
        if (target.revokedAt || target.platform !== 'windows') {
          throw new ConflictException({
            code: 'HUB_DEVICE_INELIGIBLE',
            message:
              'Only an active Windows till or kitchen PC of this business can be the hub.',
          });
        }
        if (target.isHub) return target;
        const previous = await tx.device.findFirst({
          where: {
            restaurantId: businessId,
            kind: 'shared',
            isHub: true,
            NOT: { id: target.id },
          },
          select: { id: true },
        });
        if (previous) {
          await tx.device.updateMany({
            where: { id: previous.id, restaurantId: businessId },
            data: HUB_CLEARED,
          });
        }
        const written = await tx.device.updateMany({
          where: {
            id: target.id,
            restaurantId: businessId,
            kind: 'shared',
            revokedAt: null,
          },
          data: {
            isHub: true,
            hubDesignatedAt: now,
            hubDesignatedBy: userId,
            hubStatus: Prisma.DbNull,
            hubStatusAt: null,
          },
        });
        if (written.count !== 1) throw DEVICE_NOT_FOUND();
        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId,
            action: 'device.hub_designated',
            resource: 'device',
            resourceId: target.id,
            details: {
              name: target.name,
              platform: target.platform,
              previousHubId: previous?.id ?? null,
            },
            ipAddress: ctx.ipAddress ?? undefined,
            userAgent: ctx.userAgent ?? undefined,
          },
        });
        return {
          ...target,
          isHub: true,
          hubDesignatedAt: now,
          hubDesignatedBy: userId,
          hubStatus: null,
          hubStatusAt: null,
        };
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException({
          code: 'HUB_DESIGNATION_CONFLICT',
          message:
            'Another device was made the hub at the same moment. Reload and try again.',
        });
      }
      throw err;
    }
    const [out] = await this.present([device], now);
    return out;
  }

  /** Stop a device being the hub. Idempotent; audited when it changed. */
  async clearHub(
    businessId: string,
    deviceId: string,
    userId: string,
    ctx: DeviceAuditContext = {},
  ): Promise<DeviceDto> {
    const device = await this.prisma.$transaction(async (tx) => {
      const target = await tx.device.findFirst({
        where: { id: deviceId, restaurantId: businessId, kind: 'shared' },
      });
      if (!target) throw DEVICE_NOT_FOUND();
      if (!target.isHub) return target;
      await tx.device.updateMany({
        where: { id: target.id, restaurantId: businessId },
        data: HUB_CLEARED,
      });
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'device.hub_cleared',
          resource: 'device',
          resourceId: target.id,
          details: { name: target.name },
          ipAddress: ctx.ipAddress ?? undefined,
          userAgent: ctx.userAgent ?? undefined,
        },
      });
      return {
        ...target,
        isHub: false,
        hubDesignatedAt: null,
        hubDesignatedBy: null,
        hubStatus: null,
        hubStatusAt: null,
      };
    });
    const [out] = await this.present([device]);
    return out;
  }

  // ── Personal devices (their owner) ─────────────────────────────────────

  async listPersonal(
    userId: string,
    now: Date = new Date(),
  ): Promise<PersonalDeviceListResponseDto> {
    const since = new Date(
      now.getTime() - DEVICE_LIMITS.revokedListedDays * DAY_MS,
    );
    const rows = await this.prisma.device.findMany({
      where: {
        userId,
        kind: 'personal',
        OR: [{ revokedAt: null }, { revokedAt: { gte: since } }],
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const devices = await this.present(rows, now);
    devices.sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt));
    return { devices, limit: DEVICE_LIMITS.maxPersonalDevicesPerUser };
  }

  async revokePersonal(
    userId: string,
    deviceId: string,
    ctx: DeviceAuditContext = {},
    now: Date = new Date(),
  ): Promise<DeviceDto> {
    const device = await this.prisma.$transaction(async (tx) => {
      const before = await tx.device.findFirst({
        where: { id: deviceId, userId, kind: 'personal' },
      });
      if (!before) throw DEVICE_NOT_FOUND();
      return this.revokeRow(
        tx,
        before,
        userId,
        false,
        now,
        async (sessionsEnded) => {
          await writePlatformAudit(tx, {
            actorUserId: userId,
            action: 'device.revoked',
            targetType: 'device',
            targetId: before.id,
            after: { platform: before.platform, sessionsEnded },
            ip: ctx.ipAddress ?? null,
            userAgent: ctx.userAgent ?? null,
          });
        },
      );
    });
    this.dropSockets(device.id, null);
    const [out] = await this.present([device]);
    return out;
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  private async assertBelowCap(
    db: Pick<Prisma.TransactionClient, 'device'>,
    businessId: string,
  ) {
    const live = await db.device.count({
      where: { restaurantId: businessId, kind: 'shared', revokedAt: null },
    });
    if (live >= DEVICE_LIMITS.maxSharedDevicesPerBusiness) {
      throw new ConflictException({
        code: 'DEVICE_LIMIT_REACHED',
        message: `This business has ${DEVICE_LIMITS.maxSharedDevicesPerBusiness} devices. Remove one before pairing another.`,
      });
    }
  }

  /** Rows → DTOs, with who paired/revoked them and who is signed in. */
  private async present(
    rows: Device[],
    now: Date = new Date(),
  ): Promise<DeviceDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    // Sessions are found through devices already scoped to the tenant.
    const sessions = await this.prisma.session.findMany({
      where: { deviceId: { in: ids }, expiresAt: { gt: now } },
      select: { deviceId: true, userId: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
    });
    const userIds = new Set<string>();
    for (const r of rows) {
      userIds.add(r.registeredBy);
      if (r.revokedBy) userIds.add(r.revokedBy);
    }
    for (const s of sessions) userIds.add(s.userId);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...userIds] } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(users.map((u) => [u.id, u.name ?? null]));
    const person = (id: string | null) =>
      id && nameOf.has(id) ? { id, name: nameOf.get(id) ?? null } : null;

    return rows.map((r) => {
      const mine = sessions.filter((s) => s.deviceId === r.id);
      const latest = mine[0];
      return {
        id: r.id,
        name: r.name,
        kind: r.kind as DeviceKind,
        mode: (r.mode as DeviceMode | null) ?? null,
        platform: r.platform as DevicePlatform,
        appVersion: r.appVersion,
        lastSeenAt: iso(r.lastSeenAt),
        createdAt: r.createdAt.toISOString(),
        registeredBy: person(r.registeredBy),
        revokedAt: iso(r.revokedAt),
        revokedBy: person(r.revokedBy),
        wipeRequested: !!r.wipeRequestedAt,
        activeSessions: r.revokedAt ? 0 : mine.length,
        isHub: r.isHub && !r.revokedAt,
        hubStatus: r.isHub && !r.revokedAt ? hubStatusOf(r) : null,
        signedIn:
          latest && !r.revokedAt
            ? {
                userId: latest.userId,
                name: nameOf.get(latest.userId) ?? null,
                lastActiveAt: latest.updatedAt.toISOString(),
              }
            : null,
      };
    });
  }
}

/** The hub columns cleared (no longer the hub). */
const HUB_CLEARED = {
  isHub: false,
  hubDesignatedAt: null,
  hubDesignatedBy: null,
  hubStatus: Prisma.DbNull,
  hubStatusAt: null,
};

function hubStatusOf(row: Device): DeviceHubStatusDto | null {
  const raw = row.hubStatus as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || !row.hubStatusAt) return null;
  return {
    running: raw.running === true,
    clients: typeof raw.clients === 'number' ? raw.clients : 0,
    replicaAt: typeof raw.replicaAt === 'string' ? raw.replicaAt : null,
    mdns: raw.mdns === true,
    relayed: typeof raw.relayed === 'number' ? raw.relayed : 0,
    reportedAt: row.hubStatusAt.toISOString(),
  };
}

function defaultSharedName(mode: string): string {
  if (mode === 'kitchen') return 'Kitchen screen';
  if (mode === 'captain') return 'Waiter phone';
  return 'Counter';
}
