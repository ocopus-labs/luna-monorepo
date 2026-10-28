import { BadRequestException } from '@nestjs/common';
import { PRODUCT_NAME } from 'src/lib/branding/brand';
import { adminAudit, type AdminContext, type AdminDeps } from './admin-shared';

/** Every platform setting and its value when nothing is stored. */
export const DEFAULT_PLATFORM_SETTINGS: Record<string, string> = {
  'platform.name': PRODUCT_NAME,
  'platform.support_email': '',
  'platform.maintenance_mode': 'false',
  'platform.registration_enabled': 'true',
  'platform.default_plan_slug': 'free',
  'platform.max_free_businesses': '1',
  'platform.require_email_verification': 'true',
};

/** Platform-wide settings (pa17). */
export class AdminPlatformSettingsService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  async getPlatformSettings(): Promise<Record<string, string>> {
    const stored = await this.prisma.platformSetting.findMany();
    const settings = { ...DEFAULT_PLATFORM_SETTINGS };
    for (const s of stored) {
      settings[s.key] = s.value;
    }
    return settings;
  }

  async updatePlatformSettings(
    updates: Record<string, string>,
    ctx: AdminContext,
  ): Promise<Record<string, string>> {
    // Only allow known setting keys
    const allowedKeys = Object.keys(DEFAULT_PLATFORM_SETTINGS);
    const validUpdates = Object.entries(updates).filter(
      ([key, value]) => allowedKeys.includes(key) && typeof value === 'string',
    );

    if (validUpdates.length === 0) {
      throw new BadRequestException('No valid settings to update');
    }

    await this.prisma.$transaction(async (tx) => {
      const before = await tx.platformSetting.findMany({
        where: { key: { in: validUpdates.map(([k]) => k) } },
        select: { key: true, value: true },
      });
      for (const [key, value] of validUpdates) {
        await tx.platformSetting.upsert({
          where: { key },
          create: { key, value, updatedBy: ctx.adminId },
          update: { value, updatedBy: ctx.adminId },
        });
      }
      await adminAudit(tx, ctx, {
        action: 'admin.settings.update',
        targetType: 'platform_settings',
        before: Object.fromEntries(before.map((b) => [b.key, b.value])),
        after: Object.fromEntries(validUpdates),
      });
    });

    return this.getPlatformSettings();
  }
}
