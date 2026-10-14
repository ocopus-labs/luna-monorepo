import { Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  DAILY_SUMMARY_RECIPIENT_CAPS,
  DAILY_SUMMARY_SECTIONS,
  dailySummarySettingsOf,
  featureGranted,
  getRoleRank,
  settingsVersionOf,
  USER_ROLES,
  type DailySummarySettings,
  type FeatureTier,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import { WhatsappProvider } from 'src/lib/whatsapp';
import type {
  DailySummarySettingsResponseDto,
  UpdateDailySummarySettingsDto,
} from './dto/daily-summary.dto';

export interface DailySummaryActor {
  userId: string;
  role: string | null | undefined;
  tier: FeatureTier;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Settings › Notifications › Daily summary (`settings.notifications
 * .dailySummary`, §1.7): on/off, the send time on the business clock and
 * the sections. Saved under the business row lock with the `notifications`
 * section version (409 SETTINGS_CONFLICT) and audited.
 */
@Injectable()
export class DailySummarySettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappProvider,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async get(
    restaurantId: string,
    actor: Pick<DailySummaryActor, 'role' | 'tier'>,
  ): Promise<DailySummarySettingsResponseDto> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true, timezone: true, enabledFeatures: true },
    });
    return this.view(
      dailySummarySettingsOf(row?.settings),
      settingsVersionOf(row?.settings, 'notifications'),
      row?.timezone ?? 'UTC',
      row?.enabledFeatures ?? [],
      actor,
    );
  }

  async update(
    restaurantId: string,
    dto: UpdateDailySummarySettingsDto,
    actor: DailySummaryActor,
  ): Promise<DailySummarySettingsResponseDto> {
    const { next, version, timeZone, enabledFeatures } =
      await this.prisma.$transaction(async (tx) => {
        const settings = await readSettingsForUpdate(tx, restaurantId);
        assertSettingsVersion(settings, 'notifications', dto.expectedVersion);
        const current = dailySummarySettingsOf(settings);
        const next: DailySummarySettings = {
          enabled: dto.enabled,
          sendAt: dto.sendAt,
          sections: DAILY_SUMMARY_SECTIONS.filter((s) =>
            dto.sections.includes(s),
          ),
        };
        const existing = (settings.notifications ?? {}) as Record<
          string,
          unknown
        >;
        const notifications = {
          ...existing,
          dailySummary: {
            ...((existing.dailySummary as
              Record<string, unknown> | undefined) ?? {}),
            ...next,
          },
        };
        const saved = bumpSettingsVersions({ ...settings, notifications }, [
          'notifications',
        ]);
        const row = await tx.restaurant.update({
          where: { id: restaurantId },
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input (CLAUDE.md: never strip these)
          data: { settings: saved as object },
          select: { timezone: true, enabledFeatures: true },
        });
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const k of ['enabled', 'sendAt', 'sections'] as const) {
          if (JSON.stringify(current[k]) !== JSON.stringify(next[k])) {
            changes[k] = { from: current[k], to: next[k] };
          }
        }
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId: actor.userId,
            action: 'notifications.daily_summary_updated',
            resource: 'daily_summary_settings',
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
            details: { changes } as object,
            ipAddress: actor.ipAddress,
            userAgent: actor.userAgent,
          },
        });
        return {
          next,
          version: settingsVersionOf(saved, 'notifications'),
          timeZone: row.timezone,
          enabledFeatures: row.enabledFeatures ?? [],
        };
      });
    // After commit: other devices reload (BE-READ-03).
    emitSettingsChanged(
      this.eventEmitter,
      restaurantId,
      { versions: { notifications: version } },
      ['notifications'],
    );
    return this.view(next, version, timeZone, enabledFeatures, actor);
  }

  private view(
    s: DailySummarySettings,
    version: number,
    timeZone: string,
    enabledFeatures: string[],
    actor: Pick<DailySummaryActor, 'role' | 'tier'>,
  ): DailySummarySettingsResponseDto {
    return {
      enabled: s.enabled,
      sendAt: s.sendAt,
      sections: s.sections,
      version,
      timeZone: isValidTimeZone(timeZone) ? timeZone : 'UTC',
      whatsapp: {
        planIncludes: featureGranted(actor.tier, 'daily-summary'),
        available: this.whatsapp.enabled,
      },
      lowStockAvailable:
        enabledFeatures.includes('inventory') &&
        featureGranted(actor.tier, 'inventory', enabledFeatures),
      recipientCap:
        DAILY_SUMMARY_RECIPIENT_CAPS[actor.tier] ??
        DAILY_SUMMARY_RECIPIENT_CAPS.FREE,
      tier: actor.tier,
      canEdit: getRoleRank(actor.role ?? '') >= getRoleRank(USER_ROLES.MANAGER),
    };
  }
}
