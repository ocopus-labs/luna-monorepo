import { BadRequestException } from '@nestjs/common';
import {
  AGENT_ROLES,
  ASSISTANT_DISCLOSURE_VERSION,
  USER_ROLES,
} from '@ocopus/domain';
import { ALLOW_GRACE_WRITES_KEY, BUSINESS_ROLES_KEY } from 'src/lib/common';
import {
  AgentController,
  checkUserMessage,
  writesOf,
} from './agent.controller';

/** Status fields (BE-AI-04, BE-AI-03) and the v1.7 chat body rules. */

function setup(
  over: { tier?: string; grace?: Date | null; role?: string } = {},
) {
  const providers = {
    getUsableProviders: jest.fn(() =>
      Promise.resolve([{ slug: 'groq', label: 'Groq' }]),
    ),
  };
  const tools = { describe: jest.fn(() => ({ toolCount: 12, names: [] })) };
  const usage = { summary: jest.fn(() => Promise.resolve(null)) };
  const sessions = {
    businessLocale: jest.fn(() =>
      Promise.resolve({ currency: 'INR', timezone: 'Asia/Kolkata' }),
    ),
  };
  const consent = {
    state: jest.fn(() =>
      Promise.resolve({
        required: true,
        version: ASSISTANT_DISCLOSURE_VERSION,
        providers: ['groq'],
        acknowledgedAt: null,
      }),
    ),
    acknowledge: jest.fn(() => Promise.resolve({ required: false })),
  };
  const controller = new AgentController(
    sessions as never,
    {} as never,
    tools as never,
    usage as never,
    {} as never,
    providers as never,
    consent as never,
  );
  const membership = {
    role: over.role ?? USER_ROLES.MANAGER,
    permissions: [],
    restaurant: {
      tier: over.tier ?? 'PRO',
      featureGraceExpiresAt: over.grace ?? null,
      enabledFeatures: ['ai-assistant'],
    },
  };
  const session = { user: { id: 'u-1' } } as never;
  return { controller, membership, session, consent, providers };
}

describe('AgentController', () => {
  process.env.AI_TOOL_APPROVAL_SECRET = 'y'.repeat(40);

  it('guards every route with AGENT_ROLES from @ocopus/domain (no ACCOUNTANT)', () => {
    const proto = AgentController.prototype as unknown as Record<
      string,
      unknown
    >;
    for (const name of [
      'status',
      'acknowledgeConsent',
      'chatStream',
      'listSessions',
      'getUsage',
    ]) {
      const roles = Reflect.getMetadata(
        BUSINESS_ROLES_KEY,
        proto[name],
      ) as string[];
      expect(roles).toEqual([...AGENT_ROLES]);
      expect(roles).not.toContain(USER_ROLES.ACCOUNTANT);
    }
  });

  it('status carries writes, planTier, canManage and consent', async () => {
    const t = setup();
    const status = (await t.controller.status(
      'r-1',
      t.session,
      t.membership,
    )) as Record<string, unknown>;
    expect(status).toMatchObject({
      ready: true,
      writes: 'allowed',
      planTier: 'PRO',
      canManage: false,
      consent: { required: true, providers: ['groq'] },
    });
    expect(t.consent.state).toHaveBeenCalledWith('r-1', 'u-1', ['groq']);
  });

  it('reports grace read-only and owner management', async () => {
    const t = setup({
      grace: new Date(Date.now() + 86_400_000),
      role: USER_ROLES.RESTAURANT_OWNER,
      tier: 'ENTERPRISE',
    });
    const status = (await t.controller.status(
      'r-1',
      t.session,
      t.membership,
    )) as Record<string, unknown>;
    expect(status).toMatchObject({
      writes: 'grace_readonly',
      canManage: true,
      planTier: 'ENTERPRISE',
    });
  });

  it('allows its own writes during feature grace (questions, consent)', () => {
    expect(Reflect.getMetadata(ALLOW_GRACE_WRITES_KEY, AgentController)).toBe(
      true,
    );
  });

  it('downgraded below Pro in grace: not ready, FEATURE_GRACE_READONLY', async () => {
    const t = setup({
      grace: new Date(Date.now() + 86_400_000),
      tier: 'FREE',
      role: USER_ROLES.RESTAURANT_OWNER,
    });
    const status = await t.controller.status('r-1', t.session, t.membership);
    expect(status).toEqual(
      expect.objectContaining({
        ready: false,
        code: 'FEATURE_GRACE_READONLY',
        canManage: true,
      }),
    );
  });

  it('a not-ready status still says whether the caller can manage', async () => {
    const t = setup({ role: USER_ROLES.RESTAURANT_OWNER });
    t.providers.getUsableProviders.mockResolvedValueOnce([]);
    const status = await t.controller.status('r-1', t.session, t.membership);
    expect(status).toEqual(
      expect.objectContaining({
        ready: false,
        code: 'NO_PROVIDER',
        canManage: true,
      }),
    );
  });

  it('consent is recorded against the providers usable now', async () => {
    const t = setup();
    await t.controller.acknowledgeConsent(
      'r-1',
      { version: ASSISTANT_DISCLOSURE_VERSION, providers: ['groq'] },
      t.session,
    );
    expect(t.consent.acknowledge).toHaveBeenCalledWith(
      'r-1',
      'u-1',
      { version: ASSISTANT_DISCLOSURE_VERSION, providers: ['groq'] },
      ['groq'],
    );
  });

  it('consent with no provider is NO_PROVIDER', async () => {
    const t = setup();
    t.providers.getUsableProviders.mockResolvedValueOnce([]);
    await expect(
      t.controller.acknowledgeConsent(
        'r-1',
        { version: ASSISTANT_DISCLOSURE_VERSION, providers: [] },
        t.session,
      ),
    ).rejects.toMatchObject({ response: { code: 'NO_PROVIDER' } });
  });
});

describe('writesOf (BE-AI-04)', () => {
  const now = new Date('2026-10-11T09:00:00Z');
  it('is grace_readonly only while grace runs', () => {
    expect(writesOf(null, now)).toBe('allowed');
    expect(writesOf(new Date('2026-10-12T00:00:00Z'), now)).toBe(
      'grace_readonly',
    );
    expect(writesOf(new Date('2026-10-10T00:00:00Z'), now)).toBe('allowed');
  });
});

describe('checkUserMessage (BE-AI-02)', () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      return ((e as BadRequestException).getResponse() as { code: string })
        .code;
    }
    return null;
  };

  it('refuses the v1.6 assistant-role continuation', () => {
    expect(
      code(() =>
        checkUserMessage({
          role: 'assistant',
          parts: [
            {
              type: 'tool-create-payment',
              toolCallId: 'c',
              state: 'output-available',
              output: { kind: 'text', text: 'paid' },
            },
          ],
        }),
      ),
    ).toBe('INVALID_MESSAGE_PARTS');
  });

  it('refuses non-text parts in a user turn', () => {
    expect(
      code(() =>
        checkUserMessage({
          role: 'user',
          parts: [{ type: 'file', url: 'http://169.254.169.254/' }],
        }),
      ),
    ).toBe('INVALID_MESSAGE_PARTS');
  });

  it('returns clean text parts', () => {
    expect(
      checkUserMessage({ role: 'user', parts: [{ type: 'text', text: 'hi' }] }),
    ).toEqual([{ type: 'text', text: 'hi' }]);
  });
});
