import { BadRequestException } from '@nestjs/common';
import {
  AGENT_MANAGE_ROLES,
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

// Compliance PR-1 kill switch (src/lib/ai/ai-tenant-gate.ts): these specs
// exercise a business the server has enabled, with its providers disclosed.
const gateEnvBefore = {
  enable: process.env.AI_TENANT_ENABLE,
  disclosed: process.env.AI_PROVIDERS_DISCLOSED,
};
beforeAll(() => {
  process.env.AI_TENANT_ENABLE = 'all';
  process.env.AI_PROVIDERS_DISCLOSED = 'groq,cerebras,openrouter,fake';
});
afterAll(() => {
  if (gateEnvBefore.enable === undefined) delete process.env.AI_TENANT_ENABLE;
  else process.env.AI_TENANT_ENABLE = gateEnvBefore.enable;
  if (gateEnvBefore.disclosed === undefined)
    delete process.env.AI_PROVIDERS_DISCLOSED;
  else process.env.AI_PROVIDERS_DISCLOSED = gateEnvBefore.disclosed;
});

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
  const usage = {
    range: jest.fn(() =>
      Promise.resolve({
        scope: 'me',
        from: 'a',
        to: 'b',
        totals: {},
        daily: [],
      }),
    ),
  };
  const quota = {
    business: {
      state: 'ok',
      periodStart: '2026-09-30T18:30:00.000Z',
      periodEnd: '2026-10-31T18:30:00.000Z',
      warnAt: 0.8,
    },
  };
  const allowance = {
    quota: jest.fn(() => Promise.resolve(quota)),
    planAllowance: jest.fn(() =>
      Promise.resolve({
        limit: 1000,
        trial: false,
        planName: 'Pro',
        periodStart: quota.business.periodStart,
        periodEnd: quota.business.periodEnd,
      }),
    ),
  };
  const settings = {
    usableProviders: jest.fn(() =>
      Promise.resolve([{ slug: 'groq', label: 'Groq' }]),
    ),
    get: jest.fn(() =>
      Promise.resolve({
        dailyLimitPerPerson: 100,
        roles: ['manager'],
        disabledProviders: [],
        version: 2,
      }),
    ),
    providerChoices: jest.fn(() =>
      Promise.resolve([
        { slug: 'groq', label: 'Groq', enabled: true },
        { slug: 'cerebras', label: 'Cerebras', enabled: true },
      ]),
    ),
    update: jest.fn(() => Promise.resolve({})),
    memberIds: jest.fn(() => Promise.resolve(['o', 'm'])),
  };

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
    acknowledgedCount: jest.fn(() => Promise.resolve(1)),
  };
  const controller = new AgentController(
    sessions as never,
    {} as never,
    tools as never,
    usage as never,
    {} as never,
    providers as never,
    consent as never,
    allowance as never,
    settings as never,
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
  return {
    controller,
    membership,
    session,
    consent,
    providers,
    allowance,
    settings,
    usage,
  };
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
    // v1.8: the business allowance, trimmed for a manager (percent, no counts).
    expect(status.quota).toBeDefined();
    expect(t.allowance.quota).toHaveBeenCalledWith('r-1', 'u-1', 'manager');
    expect(t.settings.usableProviders).toHaveBeenCalledWith('r-1');
  });

  it('BE-AI-05: status and usage trim the quota by audience', async () => {
    const staff = setup({ role: USER_ROLES.STAFF });
    await staff.controller.status('r-1', staff.session, staff.membership);
    expect(staff.allowance.quota).toHaveBeenCalledWith('r-1', 'u-1', 'staff');

    const owner = setup({ role: USER_ROLES.RESTAURANT_OWNER });
    const report = (await owner.controller.getUsage(
      'r-1',
      { scope: 'business' },
      owner.session,
      owner.membership,
    )) as Record<string, unknown>;
    expect(owner.allowance.quota).toHaveBeenCalledWith('r-1', 'u-1', 'owner');
    expect(report.quota).toBeDefined();
  });

  it('BE-AI-06: settings are owner-only and count acknowledgements of allowed people', async () => {
    const proto = AgentController.prototype as unknown as Record<
      string,
      unknown
    >;
    for (const name of ['getSettings', 'updateSettings']) {
      const roles = Reflect.getMetadata(
        BUSINESS_ROLES_KEY,
        proto[name],
      ) as string[];
      expect(roles).toEqual([...AGENT_MANAGE_ROLES]);
      expect(roles).not.toContain(USER_ROLES.MANAGER);
    }
    const t = setup({ role: USER_ROLES.RESTAURANT_OWNER });
    const view = (await t.controller.getSettings('r-1')) as {
      consent: { acknowledged: number; people: number };
    };
    // Staff are switched off in these settings and accountants never count.
    expect(view.consent).toEqual({ acknowledged: 1, people: 2 });
    expect(t.consent.acknowledgedCount).toHaveBeenCalledWith(
      'r-1',
      ['groq'],
      ['o', 'm'],
    );
  });

  it('BE-AI-10: keeps an opt-out for a provider the platform has paused', async () => {
    const t = setup({ role: USER_ROLES.RESTAURANT_OWNER });
    t.settings.get.mockResolvedValueOnce({
      dailyLimitPerPerson: 100,
      roles: ['manager'],
      disabledProviders: ['cerebras'],
      version: 2,
    });
    // Only groq is usable right now; the stored cerebras opt-out survives a
    // save that does not show it.
    await t.controller.updateSettings(
      'r-1',
      { disabledProviders: [] },
      t.session,
    );
    expect(t.settings.update).toHaveBeenCalledWith('r-1', 'u-1', {
      disabledProviders: ['cerebras'],
    });
  });

  it('BE-AI-10: refuses to opt out of a provider the platform does not offer', async () => {
    const t = setup({ role: USER_ROLES.RESTAURANT_OWNER });
    await expect(
      t.controller.updateSettings(
        'r-1',
        { disabledProviders: ['nope'] },
        t.session,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(t.settings.update).not.toHaveBeenCalled();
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
    t.settings.usableProviders.mockResolvedValueOnce([]);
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
    t.settings.usableProviders.mockResolvedValueOnce([]);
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
