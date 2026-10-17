import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  AgentSettingsService,
  filterProviders,
} from './agent-settings.service';
import { AgentRoleGuard } from './agent-role.guard';
import { AgentRetentionService } from './agent-retention.service';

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

/** BE-AI-06 (settings, role switch), BE-AI-10 (provider opt-out), BE-AI-16. */

function setup(settings: Record<string, unknown> = {}) {
  let stored: Record<string, unknown> = { ...settings };
  const audit: unknown[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn(() => Promise.resolve([])),
    restaurant: {
      findUnique: jest.fn(() => Promise.resolve({ settings: stored })),
      update: jest.fn(
        ({ data }: { data: { settings: Record<string, unknown> } }) => {
          stored = data.settings;
          return Promise.resolve({});
        },
      ),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: unknown }) => {
        audit.push(data);
        return Promise.resolve({});
      }),
    },
  };
  const prisma = {
    restaurant: {
      findUnique: jest.fn(() => Promise.resolve({ settings: stored })),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    businessUser: {
      findMany: jest.fn(() =>
        Promise.resolve([
          { userId: 'o', role: 'restaurant_owner' },
          { userId: 'm', role: 'manager' },
          { userId: 's', role: 'staff' },
          { userId: 'a', role: 'accountant' },
        ]),
      ),
    },
  };
  const providers = {
    getUsableProviders: jest.fn(() =>
      Promise.resolve([
        { slug: 'groq', label: 'Groq' },
        { slug: 'cerebras', label: 'Cerebras' },
      ]),
    ),
  };
  const service = new AgentSettingsService(prisma as never, providers as never);
  return { service, prisma, tx, audit, stored: () => stored };
}

describe('AgentSettingsService', () => {
  it('reads defaults when nothing is saved', async () => {
    const t = setup();
    await expect(t.service.get('r-1')).resolves.toEqual({
      dailyLimitPerPerson: 100,
      roles: ['manager', 'staff'],
      disabledProviders: [],
      version: 0,
    });
  });

  it('saves under the row lock, bumps the version and audits before/after', async () => {
    const t = setup();
    const view = await t.service.update('r-1', 'owner-1', {
      dailyLimitPerPerson: null,
      roles: ['manager'],
    });
    expect(t.tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'r-1',
    );
    expect(view).toEqual({
      dailyLimitPerPerson: null,
      roles: ['manager'],
      disabledProviders: [],
      version: 1,
    });
    expect(t.stored().assistant).toEqual({
      dailyLimitPerPerson: null,
      roles: ['manager'],
      disabledProviders: [],
    });
    expect(t.audit).toEqual([
      expect.objectContaining({
        restaurantId: 'r-1',
        action: 'assistant.settings_updated',
      }),
    ]);
  });

  it('a stale version is a 409 and writes nothing', async () => {
    const t = setup({ versions: { assistant: 3 } });
    await expect(
      t.service.update('r-1', 'o', { roles: [], expectedVersion: 2 }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(t.tx.restaurant.update).not.toHaveBeenCalled();
  });

  it('keeps fields a save does not name', async () => {
    const t = setup({
      assistant: {
        dailyLimitPerPerson: 40,
        roles: ['staff'],
        disabledProviders: ['groq'],
      },
    });
    const view = await t.service.update('r-1', 'o', {
      dailyLimitPerPerson: 60,
    });
    expect(view).toMatchObject({
      dailyLimitPerPerson: 60,
      roles: ['staff'],
      disabledProviders: ['groq'],
    });
  });

  it('refuses a switched-off role with ROLE_REQUIRED and lets owners through', async () => {
    const t = setup({ assistant: { roles: ['manager'] } });
    await expect(
      t.service.assertRoleAllowed('r-1', 'staff'),
    ).rejects.toMatchObject({
      response: { code: 'ROLE_REQUIRED' },
    });
    await expect(
      t.service.assertRoleAllowed('r-1', 'manager'),
    ).resolves.toBeUndefined();
    await expect(
      t.service.assertRoleAllowed('r-1', 'restaurant_owner'),
    ).resolves.toBeUndefined();
  });

  it('counts as assistant users only allowed agent roles (never accountants)', async () => {
    const t = setup();
    const settings = await t.service.get('r-1');
    await expect(
      t.service.memberIds('r-1', { ...settings, roles: ['manager'] }),
    ).resolves.toEqual(['o', 'm']);
    expect(t.prisma.businessUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'r-1', status: 'active' },
      }),
    );
  });

  it('drops opted-out providers, keeping fallback order (D19)', async () => {
    const t = setup({ assistant: { disabledProviders: ['groq'] } });
    await expect(t.service.usableProviders('r-1')).resolves.toEqual([
      { slug: 'cerebras', label: 'Cerebras' },
    ]);
    await expect(t.service.providerChoices('r-1')).resolves.toEqual([
      { slug: 'groq', label: 'Groq', enabled: false },
      { slug: 'cerebras', label: 'Cerebras', enabled: true },
    ]);
    expect(filterProviders([{ slug: 'a' }, { slug: 'b' }], [])).toEqual([
      { slug: 'a' },
      { slug: 'b' },
    ]);
  });
});

describe('AgentRoleGuard', () => {
  function ctx(role?: string, businessId = 'r-1') {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          params: { businessId },
          businessUser: role ? { role, permissions: [] } : undefined,
        }),
      }),
    } as never;
  }

  it('refuses staff when the owner switched staff off', async () => {
    const t = setup({ assistant: { roles: ['manager'] } });
    const guard = new AgentRoleGuard(t.service);
    await expect(guard.canActivate(ctx('staff'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(guard.canActivate(ctx('manager'))).resolves.toBe(true);
  });

  it('fails closed when the membership is missing', async () => {
    const t = setup({ assistant: { roles: [] } });
    const guard = new AgentRoleGuard(t.service);
    await expect(guard.canActivate(ctx(undefined))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('AgentRetentionService (BE-AI-16, D11)', () => {
  function retention(batches: string[][]) {
    const calls: {
      scrub: unknown[];
      deleted: unknown[];
      where: unknown[];
      ledger: unknown[];
    } = { scrub: [], deleted: [], where: [], ledger: [] };
    const queue = [...batches];
    const prisma = {
      agentSession: {
        findMany: jest.fn((args: { where: unknown }) => {
          calls.where.push(args.where);
          return Promise.resolve((queue.shift() ?? []).map((id) => ({ id })));
        }),
        deleteMany: jest.fn((args: unknown) => {
          calls.deleted.push(args);
          return Promise.resolve({ count: 0 });
        }),
      },
      agentToolCall: {
        updateMany: jest.fn((args: unknown) => {
          calls.scrub.push(args);
          return Promise.resolve({ count: 0 });
        }),
      },
      aiAllowanceLedger: {
        updateMany: jest.fn((args: unknown) => {
          calls.ledger.push(args);
          return Promise.resolve({ count: 0 });
        }),
      },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    return {
      service: new AgentRetentionService(prisma as never),
      calls,
      prisma,
    };
  }

  const due = {
    OR: [
      { deletedAt: { lt: new Date('2026-09-11T00:00:00Z') } },
      { lastMessageAt: { lt: new Date('2026-04-14T00:00:00Z') } },
    ],
  };

  it('purges deleted (30 days) and inactive (180 days) sessions, re-checking the rule in every statement', async () => {
    const t = retention([['s-1', 's-2']]);
    const { purged } = await t.service.sweep(new Date('2026-10-11T00:00:00Z'));
    expect(purged).toBe(2);
    expect(t.calls.where[0]).toEqual(due);
    // The audit rows stay (FK SET NULL); only their payload is cleared, and
    // only for conversations still due when the statement runs.
    expect(t.calls.scrub[0]).toMatchObject({
      where: { sessionId: { in: ['s-1', 's-2'] }, session: due },
      data: { errorText: null },
    });
    expect(t.calls.deleted[0]).toEqual({
      where: { id: { in: ['s-1', 's-2'] }, ...due },
    });
  });

  it('clears orphaned tool-call payloads and ages the ledger after 180 days', async () => {
    const t = retention([]);
    await t.service.sweep(new Date('2026-10-11T00:00:00Z'));
    expect(t.calls.scrub.at(-1)).toMatchObject({
      where: { sessionId: null },
      data: { errorText: null },
    });
    expect(t.calls.ledger[0]).toMatchObject({
      where: { createdAt: { lt: new Date('2026-04-14T00:00:00Z') } },
      data: { userId: null, sessionId: null },
    });
  });

  it('runs no purge transaction when nothing is due', async () => {
    const t = retention([]);
    await expect(t.service.sweep(new Date())).resolves.toEqual({ purged: 0 });
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });
});
