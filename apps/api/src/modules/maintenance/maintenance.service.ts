import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { PrismaService } from '../prisma/prisma.service';
import {
  writePlatformAudit,
  type AuditRequestContext,
} from 'src/lib/billing/platform-audit';

/**
 * Maintenance mode (platform-admin brief §10, D17).
 *
 * Stored as three platform settings (`platform.maintenance_mode`, `_message`,
 * `_until`). Read through a 5-second **shared** cache (cache-manager: Redis
 * when `REDIS_URL` is set) plus a 1-second per-process memo, so every API
 * instance sees a change within about 5 s and a request never waits on the
 * database for it. Writing clears both, so the instance that changed it flips
 * at once and the others within the TTL.
 *
 * `until` is the expected end shown to users; maintenance stays on until an
 * admin turns it off (default, confirm). A database error reads as "off"
 * (fail-open: if the database is down every route fails anyway) and is logged.
 */
export interface MaintenanceState {
  on: boolean;
  message: string | null;
  until: Date | null;
}

export const MAINTENANCE_KEYS = {
  on: 'platform.maintenance_mode',
  message: 'platform.maintenance_message',
  until: 'platform.maintenance_until',
} as const;

const CACHE_KEY = 'platform:maintenance:v1';
export const MAINTENANCE_SHARED_TTL_MS = 5_000;
const MEMO_TTL_MS = 1_000;
export const MAINTENANCE_MESSAGE_MAX = 200;

const OFF: MaintenanceState = { on: false, message: null, until: null };

interface CachedState {
  on: boolean;
  message: string | null;
  until: string | null;
}

function toCached(s: MaintenanceState): CachedState {
  return {
    on: s.on,
    message: s.message,
    until: s.until ? s.until.toISOString() : null,
  };
}

function fromCached(c: CachedState): MaintenanceState {
  return {
    on: c.on === true,
    message: c.message ?? null,
    until: c.until ? new Date(c.until) : null,
  };
}

@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);
  private memo: { at: number; state: MaintenanceState } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cache?: Cache,
  ) {}

  async getState(now = Date.now()): Promise<MaintenanceState> {
    if (this.memo && now - this.memo.at < MEMO_TTL_MS) return this.memo.state;
    let state: MaintenanceState | null = null;
    try {
      const cached = await this.cache?.get<CachedState>(CACHE_KEY);
      if (cached) state = fromCached(cached);
    } catch {
      // A cache outage falls through to the database.
    }
    if (!state) {
      state = await this.readFromDb();
      try {
        await this.cache?.set(
          CACHE_KEY,
          toCached(state),
          MAINTENANCE_SHARED_TTL_MS,
        );
      } catch {
        // Best effort.
      }
    }
    this.memo = { at: now, state };
    return state;
  }

  private async readFromDb(): Promise<MaintenanceState> {
    try {
      const rows = await this.prisma.platformSetting.findMany({
        where: { key: { in: Object.values(MAINTENANCE_KEYS) } },
        select: { key: true, value: true },
      });
      const get = (k: string) => rows.find((r) => r.key === k)?.value ?? null;
      const until = get(MAINTENANCE_KEYS.until);
      const untilDate = until ? new Date(until) : null;
      return {
        on: get(MAINTENANCE_KEYS.on) === 'true',
        message: get(MAINTENANCE_KEYS.message) || null,
        until:
          untilDate && !Number.isNaN(untilDate.getTime()) ? untilDate : null,
      };
    } catch (err) {
      this.logger.error(
        `Maintenance state unreadable; treating as off: ${err instanceof Error ? err.message : err}`,
      );
      return OFF;
    }
  }

  /** Drop both caches (after a write, or in tests). */
  async invalidate(): Promise<void> {
    this.memo = null;
    try {
      await this.cache?.del(CACHE_KEY);
    } catch {
      // Best effort: the shared entry expires in 5 s anyway.
    }
  }

  /**
   * Write the state and its platform audit row in one transaction. Step-up
   * for turning it on is checked by the caller (AdminController).
   */
  async setState(
    next: MaintenanceState,
    actor: { adminId: string } & AuditRequestContext,
  ): Promise<MaintenanceState> {
    const message =
      next.message?.trim().slice(0, MAINTENANCE_MESSAGE_MAX) || null;
    const values: Record<string, string> = {
      [MAINTENANCE_KEYS.on]: next.on ? 'true' : 'false',
      [MAINTENANCE_KEYS.message]: message ?? '',
      [MAINTENANCE_KEYS.until]: next.until ? next.until.toISOString() : '',
    };
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.platformSetting.findMany({
        where: { key: { in: Object.values(MAINTENANCE_KEYS) } },
        select: { key: true, value: true },
      });
      for (const [key, value] of Object.entries(values)) {
        await tx.platformSetting.upsert({
          where: { key },
          create: { key, value, updatedBy: actor.adminId },
          update: { value, updatedBy: actor.adminId },
        });
      }
      const was = before.find((b) => b.key === MAINTENANCE_KEYS.on)?.value;
      await writePlatformAudit(tx, {
        actorUserId: actor.adminId,
        action: next.on ? 'admin.maintenance.on' : 'admin.maintenance.off',
        targetType: 'platform_settings',
        targetId: 'maintenance',
        before: { on: was === 'true' },
        after: {
          on: next.on,
          hasMessage: !!message,
          until: values[MAINTENANCE_KEYS.until] || null,
        },
        ip: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      });
    });
    await this.invalidate();
    this.logger.warn(
      `Maintenance turned ${next.on ? 'ON' : 'off'} by admin ${actor.adminId}`,
    );
    return this.getState();
  }
}
