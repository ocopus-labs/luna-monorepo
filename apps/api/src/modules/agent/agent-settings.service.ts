import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  assistantAllowsRole,
  isAgentRole,
  readAssistantSettings,
  settingsVersionOf,
  type AssistantSettings,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AiProviderService } from 'src/modules/ai/ai-provider.service';
import { aiTenantEnabled, gateProviders } from 'src/lib/ai/ai-tenant-gate';
import type { AiProviderDefinition } from 'src/modules/ai/provider-registry';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';

export interface AgentSettingsView extends AssistantSettings {
  /** `settings.versions.assistant`, for `expectedVersion` on the next save. */
  version: number;
}

export interface UpdateAgentSettingsInput {
  dailyLimitPerPerson?: number | null;
  roles?: string[];
  disabledProviders?: string[];
  expectedVersion?: number;
}

/**
 * Per-business assistant settings (BE-AI-06, BE-AI-10; brief §5.11):
 * `settings.assistant = { dailyLimitPerPerson, roles, disabledProviders }`.
 *
 * Read on every assistant request (the role gate, the provider list, the
 * per-person limit), so the read is one primary-key select of the settings
 * blob. Written under the business row lock with the section version, like
 * every other settings section.
 */
@Injectable()
export class AgentSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: AiProviderService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async get(businessId: string): Promise<AgentSettingsView> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });
    const settings = (row?.settings ?? {}) as Record<string, unknown>;
    return {
      ...readAssistantSettings(settings.assistant),
      version: settingsVersionOf(settings, 'assistant'),
    };
  }

  /**
   * Refuse a role the owner has switched off (BE-AI-06): `ROLE_REQUIRED`,
   * the same code the roles guard uses, so the web shows one role state.
   */
  async assertRoleAllowed(businessId: string, role: string): Promise<void> {
    const settings = await this.get(businessId);
    if (assistantAllowsRole(settings, role)) return;
    throw new ForbiddenException({
      code: 'ROLE_REQUIRED',
      message:
        'The owner has turned the assistant off for your role in this business.',
    });
  }

  /**
   * The providers this business may send data to: the platform's usable
   * ones minus the business's opt-outs (D19), in fallback order.
   */
  async usableProviders(businessId: string): Promise<AiProviderDefinition[]> {
    // Compliance PR-1 kill switch: nothing for a business the server hasn't
    // enabled, and never a provider the privacy notice doesn't name.
    if (!aiTenantEnabled(businessId)) return [];
    const [usable, settings] = await Promise.all([
      this.providers.getUsableProviders(),
      this.get(businessId),
    ]);
    return filterProviders(
      gateProviders(businessId, usable),
      settings.disabledProviders,
    );
  }

  /**
   * The people who can use the assistant here: active members in an agent
   * role the settings allow. Ids only, for counting acknowledgements.
   */
  async memberIds(
    businessId: string,
    settings: AssistantSettings,
  ): Promise<string[]> {
    const members = await this.prisma.businessUser.findMany({
      where: { businessId, status: 'active' },
      select: { userId: true, role: true },
    });
    return members
      .filter(
        (m) => isAgentRole(m.role) && assistantAllowsRole(settings, m.role),
      )
      .map((m) => m.userId);
  }

  /** Every platform-usable provider with whether this business allows it. */
  async providerChoices(
    businessId: string,
  ): Promise<{ slug: string; label: string; enabled: boolean }[]> {
    const [platformUsable, settings] = await Promise.all([
      this.providers.getUsableProviders(),
      this.get(businessId),
    ]);
    const usable = gateProviders(businessId, platformUsable);
    const off = new Set(settings.disabledProviders);
    return usable.map((p) => ({
      slug: p.slug,
      label: p.label,
      enabled: !off.has(p.slug),
    }));
  }

  async update(
    businessId: string,
    userId: string,
    input: UpdateAgentSettingsInput,
  ): Promise<AgentSettingsView> {
    return this.prisma
      .$transaction(async (tx) => {
        const settings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(settings, 'assistant', input.expectedVersion);
        const current = readAssistantSettings(settings.assistant);
        // Normalised through the reader, so what is stored is exactly what the
        // next read returns (unknown roles and duplicate slugs drop out).
        const next = readAssistantSettings({
          dailyLimitPerPerson:
            input.dailyLimitPerPerson === undefined
              ? current.dailyLimitPerPerson
              : input.dailyLimitPerPerson,
          roles: input.roles ?? current.roles,
          disabledProviders:
            input.disabledProviders ?? current.disabledProviders,
        });
        const nextSettings = bumpSettingsVersions(
          { ...settings, assistant: next },
          ['assistant'],
        );
        await tx.business.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'assistant.settings_updated',
            resource: 'assistant',
            details: { before: current, after: next } as object,
          },
        });
        return {
          ...next,
          version: settingsVersionOf(nextSettings, 'assistant'),
        };
      })
      .then((saved) => {
        // After commit: other devices reload (BE-READ-03).
        emitSettingsChanged(
          this.eventEmitter,
          businessId,
          { versions: { assistant: saved.version } },
          ['assistant'],
        );
        return saved;
      });
  }
}

/** `usable` without the slugs a business switched off, order kept. */
export function filterProviders<T extends { slug: string }>(
  usable: readonly T[],
  disabled: readonly string[],
): T[] {
  if (!disabled.length) return [...usable];
  const off = new Set(disabled);
  return usable.filter((p) => !off.has(p.slug));
}
