import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  OFFLINE_TENDERS,
  offlineSettingsOf,
  settingsVersionOf,
  type OfflineSettings,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import type { OfflineAuditContext } from './offline-grant.service';
import type {
  OfflineSettingsResponseDto,
  UpdateOfflineSettingsDto,
} from './dto';

/**
 * `Restaurant.settings.offline` (offline-write-brief §6.4, §8.1, §9, §18.1):
 * the grant window and the offline caps. Saved under the business row lock
 * with a section version (409 SETTINGS_CONFLICT), audited with the old and
 * new value of every field that changed. The settings trigger records the
 * `settings/offline` change in the feed; devices pick the new values up with
 * their next grant (refreshed hourly while online), never earlier: a grant
 * already issued keeps its caps until it expires.
 */
@Injectable()
export class OfflineSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async get(restaurantId: string): Promise<OfflineSettingsResponseDto> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true, currency: true },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    }
    return {
      ...offlineSettingsOf(row.settings, row.currency),
      currency: row.currency || 'INR',
      version: settingsVersionOf(row.settings, 'offline'),
    };
  }

  async update(
    restaurantId: string,
    input: UpdateOfflineSettingsDto,
    userId: string,
    ctx: OfflineAuditContext = {},
  ): Promise<OfflineSettingsResponseDto> {
    const { expectedVersion, ...rest } = input;
    const { next, saved, currency } = await this.prisma.$transaction(
      async (tx) => {
        const settings = await readSettingsForUpdate(tx, restaurantId);
        assertSettingsVersion(settings, 'offline', expectedVersion);
        const biz = await tx.restaurant.findUnique({
          where: { id: restaurantId },
          select: { currency: true },
        });
        const currency = biz?.currency || 'INR';
        const current = offlineSettingsOf(settings, currency);
        const patch = Object.fromEntries(
          Object.entries(rest).filter(([, v]) => v !== undefined),
        ) as Partial<OfflineSettings>;
        const next = offlineSettingsOf(
          {
            offline: {
              ...current,
              ...patch,
              // Keep the canonical order whatever order was sent.
              ...(patch.tenders
                ? {
                    tenders: OFFLINE_TENDERS.filter((t) =>
                      patch.tenders.includes(t),
                    ),
                  }
                : {}),
            },
          },
          currency,
        );
        const diff: Record<string, { from: unknown; to: unknown }> = {};
        for (const k of Object.keys(next) as (keyof OfflineSettings)[]) {
          if (JSON.stringify(current[k]) !== JSON.stringify(next[k])) {
            diff[k] = { from: current[k], to: next[k] };
          }
        }
        const saved = bumpSettingsVersions({ ...settings, offline: next }, [
          'offline',
        ]);
        await tx.restaurant.update({
          where: { id: restaurantId },
          data: { settings: saved as object },
        });
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId,
            action: 'offline.settings_updated',
            resource: 'offline_settings',
            details: { changes: diff } as object,
            ipAddress: ctx.ipAddress ?? undefined,
            userAgent: ctx.userAgent ?? undefined,
          },
        });
        return { next, saved, currency };
      },
    );
    const version = settingsVersionOf(saved, 'offline');
    emitSettingsChanged(
      this.eventEmitter,
      restaurantId,
      { versions: { offline: version } },
      ['offline'],
    );
    return { ...next, currency, version };
  }
}
