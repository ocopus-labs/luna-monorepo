import { Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  AGGREGATOR_CHANNEL_INFO,
  aggregatorSettingsOf,
  canSeeRevenue,
  getRoleRank,
  settingsVersionOf,
  USER_ROLES,
  type AggregatorChannelSettings,
  type AggregatorSettings,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import type {
  AggregatorSettingsResponseDto,
  UpdateAggregatorSettingsDto,
} from './dto/aggregator-settings.dto';

const isManager = (role: string | null | undefined) =>
  getRoleRank(role ?? '') >= getRoleRank(USER_ROLES.MANAGER);
/** The one revenue rule (`canSeeRevenue`): MANAGER and above, and ACCOUNTANT. */
const readsRevenue = (role: string | null | undefined) =>
  canSeeRevenue(role ?? '');

/**
 * Settings › Online apps (`Restaurant.settings.aggregators`, AG-04): per
 * delivery app, whether the POS offers it, the operator's GSTIN for GSTR-1
 * Table 14(b), and a commission % for estimated net in reports. Saved under
 * the business row lock with a section version (409 SETTINGS_CONFLICT), and
 * audited with what changed.
 */
@Injectable()
export class AggregatorSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async get(
    restaurantId: string,
    role: string | null | undefined,
  ): Promise<AggregatorSettingsResponseDto> {
    const row = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true },
    });
    return AggregatorSettingsService.view(
      aggregatorSettingsOf(row?.settings),
      settingsVersionOf(row?.settings, 'aggregators'),
      role,
    );
  }

  async update(
    restaurantId: string,
    dto: UpdateAggregatorSettingsDto,
    actor: {
      userId: string;
      role: string | null | undefined;
      ipAddress?: string;
      userAgent?: string;
    },
  ): Promise<AggregatorSettingsResponseDto> {
    const { next, version } = await this.prisma.$transaction(async (tx) => {
      const settings = await readSettingsForUpdate(tx, restaurantId);
      assertSettingsVersion(settings, 'aggregators', dto.expectedVersion);
      const current = aggregatorSettingsOf(settings);
      const patch = new Map(dto.channels.map((c) => [c.channel, c]));
      const channels: AggregatorChannelSettings[] = current.channels.map(
        (c) => {
          const p = patch.get(c.channel);
          if (!p) return c;
          return {
            channel: c.channel,
            enabled: p.enabled,
            operatorGstin:
              p.operatorGstin === undefined
                ? c.operatorGstin
                : p.operatorGstin
                  ? p.operatorGstin.trim().toUpperCase()
                  : null,
            commissionPct:
              p.commissionPct === undefined ? c.commissionPct : p.commissionPct,
          };
        },
      );
      // Read back through the lenient reader, so what is stored is exactly
      // what every reader sees.
      const next = aggregatorSettingsOf({ aggregators: { channels } });
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      next.channels.forEach((c, i) => {
        const before = current.channels[i];
        for (const k of [
          'enabled',
          'operatorGstin',
          'commissionPct',
        ] as const) {
          if (before[k] !== c[k]) {
            changes[`${c.channel}.${k}`] = { from: before[k], to: c[k] };
          }
        }
      });
      const saved = bumpSettingsVersions(
        { ...settings, aggregators: { channels: next.channels } },
        ['aggregators'],
      );
      await tx.restaurant.update({
        where: { id: restaurantId },
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input (CLAUDE.md: never strip these)
        data: { settings: saved as object },
      });
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: actor.userId,
          action: 'aggregators.settings_updated',
          resource: 'aggregator_settings',
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: { changes } as object,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
      return {
        next,
        version: settingsVersionOf(saved, 'aggregators'),
      };
    });
    // After commit: other devices reload (BE-READ-03).
    emitSettingsChanged(
      this.eventEmitter,
      restaurantId,
      { versions: { aggregators: version } },
      ['aggregators'],
    );
    return AggregatorSettingsService.view(next, version, actor.role);
  }

  static view(
    settings: AggregatorSettings,
    version: number,
    role: string | null | undefined,
  ): AggregatorSettingsResponseDto {
    const revenue = readsRevenue(role);
    return {
      channels: settings.channels.map((c) => ({
        channel: c.channel,
        label: AGGREGATOR_CHANNEL_INFO[c.channel].label,
        enabled: c.enabled,
        operatorGstin: c.operatorGstin,
        commissionPct: revenue ? c.commissionPct : null,
        operatorPaysGst: AGGREGATOR_CHANNEL_INFO[c.channel].operatorPaysGst,
      })),
      version,
      canEdit: isManager(role),
    };
  }
}
