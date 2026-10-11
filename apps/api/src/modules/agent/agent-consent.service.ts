import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ASSISTANT_DISCLOSURE_VERSION } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * The assistant's data-disclosure consent (BE-AI-03, PRD 15 AI-FR-28, D18).
 *
 * Per user per business, not per device: acknowledging on a phone means the
 * laptop doesn't ask (Q37). The record names the disclosure version and the
 * provider list it was shown with, because what the person agreed to is "my
 * questions and this business's data go to *these* services". A new version or
 * a different provider list asks again, once.
 *
 * Release blocker: `/chat` refuses with `403 CONSENT_REQUIRED` until this says
 * yes, so a client that skips the screen still cannot send.
 */

/** `status.consent` / `POST /consent` response (contract v1.7). */
export interface AgentConsentState {
  required: boolean;
  version: string;
  providers: string[];
  acknowledgedAt: string | null;
}

/** Sorted, de-duplicated, so order in the provider registry never re-asks. */
export function normalizeProviders(slugs: readonly string[]): string[] {
  return [...new Set(slugs.map((s) => s.trim()).filter(Boolean))].sort();
}

function sameProviders(stored: unknown, current: readonly string[]): boolean {
  if (!Array.isArray(stored)) return false;
  const a = normalizeProviders(
    stored.filter((s): s is string => typeof s === 'string'),
  );
  return a.length === current.length && a.every((s, i) => s === current[i]);
}

@Injectable()
export class AgentConsentService {
  constructor(private readonly prisma: PrismaService) {}

  /** Where this user stands with the current disclosure. */
  async state(
    restaurantId: string,
    userId: string,
    providerSlugs: readonly string[],
  ): Promise<AgentConsentState> {
    const providers = normalizeProviders(providerSlugs);
    const row = await this.prisma.agentConsent.findUnique({
      where: {
        userId_restaurantId_version: {
          userId,
          restaurantId,
          version: ASSISTANT_DISCLOSURE_VERSION,
        },
      },
      select: { providers: true, acknowledgedAt: true },
    });
    const current = row !== null && sameProviders(row.providers, providers);
    return {
      required: !current,
      version: ASSISTANT_DISCLOSURE_VERSION,
      providers,
      acknowledgedAt: current ? row.acknowledgedAt.toISOString() : null,
    };
  }

  /**
   * Record an acknowledgement of exactly what the client showed.
   *
   * The client echoes the version and providers from `status.consent`; if the
   * server's current disclosure differs (the provider list changed in between),
   * agreeing to the old text is not agreeing to this one, so it is refused and
   * the client re-reads.
   */
  async acknowledge(
    restaurantId: string,
    userId: string,
    input: { version: string; providers: readonly string[] },
    currentProviderSlugs: readonly string[],
  ): Promise<AgentConsentState> {
    const current = normalizeProviders(currentProviderSlugs);
    const shown = normalizeProviders(input.providers);
    if (
      input.version !== ASSISTANT_DISCLOSURE_VERSION ||
      shown.length !== current.length ||
      shown.some((s, i) => s !== current[i])
    ) {
      throw new ConflictException({
        code: 'CONSENT_VERSION_MISMATCH',
        message:
          'The assistant disclosure changed since it was shown. Read it again before agreeing.',
      });
    }

    const providers = current as unknown as Prisma.InputJsonValue;
    const row = await this.prisma.agentConsent.upsert({
      where: {
        userId_restaurantId_version: {
          userId,
          restaurantId,
          version: ASSISTANT_DISCLOSURE_VERSION,
        },
      },
      create: {
        userId,
        restaurantId,
        version: ASSISTANT_DISCLOSURE_VERSION,
        providers,
      },
      update: { providers, acknowledgedAt: new Date() },
      select: { acknowledgedAt: true },
    });

    return {
      required: false,
      version: ASSISTANT_DISCLOSURE_VERSION,
      providers: current,
      acknowledgedAt: row.acknowledgedAt.toISOString(),
    };
  }

  /**
   * How many of the business's assistant users have acknowledged the current
   * disclosure for exactly these providers (Features › Assistant, brief
   * §5.11). Counts only, never who.
   */
  async acknowledgedCount(
    restaurantId: string,
    providerSlugs: readonly string[],
    userIds: readonly string[],
  ): Promise<number> {
    if (!userIds.length) return 0;
    const providers = normalizeProviders(providerSlugs);
    const rows = await this.prisma.agentConsent.findMany({
      where: {
        restaurantId,
        version: ASSISTANT_DISCLOSURE_VERSION,
        userId: { in: [...userIds] },
      },
      select: { providers: true },
    });
    return rows.filter((r) => sameProviders(r.providers, providers)).length;
  }

  /** Refuse a chat turn until the current disclosure is acknowledged. */
  async assertConsented(
    restaurantId: string,
    userId: string,
    providerSlugs: readonly string[],
  ): Promise<void> {
    const state = await this.state(restaurantId, userId, providerSlugs);
    if (state.required) {
      throw new ForbiddenException({
        code: 'CONSENT_REQUIRED',
        message:
          'Read and acknowledge how the assistant handles data before sending a message.',
      });
    }
  }
}
