import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ASSISTANT_DISCLOSURE_VERSION } from '@ocopus/domain';
import {
  AgentConsentService,
  normalizeProviders,
} from './agent-consent.service';

/** BE-AI-03 / D18: one acknowledgement per user per business per version. */

function setup(stored: { providers: unknown; acknowledgedAt: Date } | null) {
  const prisma = {
    agentConsent: {
      findUnique: jest.fn(() => Promise.resolve(stored)),
      upsert: jest.fn(() =>
        Promise.resolve({
          acknowledgedAt: new Date('2026-10-11T09:00:00.000Z'),
        }),
      ),
    },
  };
  return { prisma, service: new AgentConsentService(prisma as never) };
}

describe('AgentConsentService', () => {
  it('normalises provider lists so registry order never re-asks', () => {
    expect(normalizeProviders(['groq', 'cerebras', 'groq', ' '])).toEqual([
      'cerebras',
      'groq',
    ]);
  });

  it('a first-time user must acknowledge', async () => {
    const { service, prisma } = setup(null);
    const state = await service.state('r-1', 'u-1', ['groq']);
    expect(state).toEqual({
      required: true,
      version: ASSISTANT_DISCLOSURE_VERSION,
      providers: ['groq'],
      acknowledgedAt: null,
    });
    // Scoped to this user, this business, this version.
    expect(prisma.agentConsent.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_restaurantId_version: {
            userId: 'u-1',
            restaurantId: 'r-1',
            version: ASSISTANT_DISCLOSURE_VERSION,
          },
        },
      }),
    );
  });

  it('an acknowledgement on another device counts (server record)', async () => {
    const { service } = setup({
      providers: ['cerebras', 'groq'],
      acknowledgedAt: new Date('2026-10-10T08:00:00.000Z'),
    });
    const state = await service.state('r-1', 'u-1', ['groq', 'cerebras']);
    expect(state.required).toBe(false);
    expect(state.acknowledgedAt).toBe('2026-10-10T08:00:00.000Z');
  });

  it('asks again when the provider list changes (D18)', async () => {
    const { service } = setup({
      providers: ['groq'],
      acknowledgedAt: new Date(),
    });
    expect(
      (await service.state('r-1', 'u-1', ['groq', 'openrouter'])).required,
    ).toBe(true);
  });

  it('records exactly what was shown', async () => {
    const { service, prisma } = setup(null);
    const state = await service.acknowledge(
      'r-1',
      'u-1',
      {
        version: ASSISTANT_DISCLOSURE_VERSION,
        providers: ['groq', 'cerebras'],
      },
      ['cerebras', 'groq'],
    );
    expect(state).toEqual({
      required: false,
      version: ASSISTANT_DISCLOSURE_VERSION,
      providers: ['cerebras', 'groq'],
      acknowledgedAt: '2026-10-11T09:00:00.000Z',
    });
    const [upsert] = prisma.agentConsent.upsert.mock.calls[0] as unknown as [
      { create: Record<string, unknown> },
    ];
    expect(upsert.create).toMatchObject({
      userId: 'u-1',
      restaurantId: 'r-1',
      providers: ['cerebras', 'groq'],
    });
  });

  it('refuses a stale version or provider list with CONSENT_VERSION_MISMATCH', async () => {
    const { service, prisma } = setup(null);
    for (const input of [
      { version: 'old', providers: ['groq'] },
      { version: ASSISTANT_DISCLOSURE_VERSION, providers: ['groq'] },
    ]) {
      const err = await service
        .acknowledge('r-1', 'u-1', input, ['groq', 'openrouter'])
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toMatchObject({
        code: 'CONSENT_VERSION_MISMATCH',
      });
    }
    expect(prisma.agentConsent.upsert).not.toHaveBeenCalled();
  });

  it('assertConsented throws CONSENT_REQUIRED until acknowledged', async () => {
    const { service } = setup(null);
    const err = await service
      .assertConsented('r-1', 'u-1', ['groq'])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect((err as ForbiddenException).getResponse()).toMatchObject({
      code: 'CONSENT_REQUIRED',
    });

    const ok = setup({ providers: ['groq'], acknowledgedAt: new Date() });
    await expect(
      ok.service.assertConsented('r-1', 'u-1', ['groq']),
    ).resolves.toBeUndefined();
  });
});
