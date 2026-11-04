import { ModelCatalogService } from './model-catalog.service';

/**
 * Catalog reconciliation after an OpenRouter sync.
 *
 * The previous implementation ended the sync with
 * `deleteMany({ modelId: { notIn: liveIds } })`. Two failure modes followed
 * from that. A model that briefly stopped being free lost the operator's
 * `enabled`/`isDefault` choices when its row was deleted — silently changing
 * which model the assistant runs — and a 200 response whose shape had changed
 * produced an empty `liveIds`, which matches every row and wiped the catalog.
 */
describe('ModelCatalogService.syncOpenRouter', () => {
  let prisma: {
    aiModel: {
      upsert: jest.Mock;
      updateMany: jest.Mock;
      deleteMany: jest.Mock;
      findMany: jest.Mock;
    };
  };
  let service: ModelCatalogService;
  let fetchMock: jest.SpyInstance;

  const freeToolModel = (id: string) => ({
    id,
    name: id,
    context_length: 8192,
    pricing: { prompt: '0', completion: '0' },
    supported_parameters: ['tools'],
  });

  const reply = (body: unknown, ok = true) =>
    ({
      ok,
      status: ok ? 200 : 500,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    }) as unknown as Response;

  /** `/models` answers `body`; `/endpoints/zdr` answers `zdr` (default: none). */
  const respondWith = (
    body: unknown,
    ok = true,
    zdr: unknown = { data: [] },
  ) => {
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation((url) =>
        Promise.resolve(
          String(url as string).includes('/endpoints/zdr')
            ? reply(zdr)
            : reply(body, ok),
        ),
      );
  };

  beforeEach(() => {
    prisma = {
      aiModel: {
        upsert: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    service = new ModelCatalogService(prisma as never);
  });

  afterEach(() => fetchMock?.mockRestore());

  it('never deletes catalog rows', async () => {
    respondWith({ data: [freeToolModel('a/free-1')] });

    await service.syncOpenRouter();

    expect(prisma.aiModel.deleteMany).not.toHaveBeenCalled();
  });

  it('disables models that are no longer free instead of removing them', async () => {
    respondWith({ data: [freeToolModel('a/free-1')] });

    await service.syncOpenRouter();

    expect(prisma.aiModel.updateMany).toHaveBeenCalledWith({
      where: {
        providerSlug: 'openrouter',
        modelId: { notIn: ['a/free-1'] },
        enabled: true,
      },
      data: { enabled: false, isFree: false, isDefault: false },
    });
  });

  it('leaves the catalog untouched when the payload yields nothing usable', async () => {
    // The regression that would wipe every OpenRouter row: a 200 whose shape
    // changed, so nothing matches the free + tool-capable filter.
    respondWith({ data: [{ id: 'a/paid', pricing: { prompt: '0.5' } }] });

    const result = await service.syncOpenRouter();

    expect(prisma.aiModel.updateMany).not.toHaveBeenCalled();
    expect(prisma.aiModel.deleteMany).not.toHaveBeenCalled();
    expect(result.synced).toBe(0);
  });

  it('leaves the catalog untouched on an empty data array', async () => {
    respondWith({ data: [] });

    await service.syncOpenRouter();

    expect(prisma.aiModel.updateMany).not.toHaveBeenCalled();
  });

  it('leaves the catalog untouched when the response omits data entirely', async () => {
    respondWith({ unexpected: 'shape' });

    await service.syncOpenRouter();

    expect(prisma.aiModel.updateMany).not.toHaveBeenCalled();
    expect(prisma.aiModel.upsert).not.toHaveBeenCalled();
  });

  it('leaves the catalog untouched when the request fails', async () => {
    respondWith({}, false);

    await service.syncOpenRouter();

    expect(prisma.aiModel.updateMany).not.toHaveBeenCalled();
  });

  it('upserts each usable model', async () => {
    respondWith({
      data: [freeToolModel('a/free-1'), freeToolModel('b/free-2')],
    });

    const result = await service.syncOpenRouter();

    expect(prisma.aiModel.upsert).toHaveBeenCalledTimes(2);
    expect(result.synced).toBe(2);
  });

  it('does not clobber operator-owned enabled state on upsert', async () => {
    respondWith({ data: [freeToolModel('a/free-1')] });

    await service.syncOpenRouter();

    const [args] = prisma.aiModel.upsert.mock.calls[0] as [
      { update: Record<string, unknown> },
    ];
    expect(args.update).not.toHaveProperty('enabled');
    expect(args.update).not.toHaveProperty('isDefault');
  });

  // BE-AI-10 / AI-11: a model OpenRouter just listed must not become the
  // live model without an admin switching it on.
  it('creates a newly synced model disabled', async () => {
    respondWith({ data: [freeToolModel('new/free-model')] });

    await service.syncOpenRouter();

    const [args] = prisma.aiModel.upsert.mock.calls[0] as [
      { create: Record<string, unknown> },
    ];
    expect(args.create).toMatchObject({ enabled: false });
  });
  const paidToolModel = (id: string) => ({
    id,
    name: id,
    context_length: 200000,
    pricing: { prompt: '0.000001', completion: '0.000005' },
    supported_parameters: ['tools'],
  });
  const zdrList = (...ids: string[]) => ({
    data: ids.map((model_id) => ({
      model_id,
      supported_parameters: ['tools'],
    })),
  });

  // Option A (2026-11-04): ZDR routing stays; a paid model with a ZDR
  // endpoint must be listable so an admin can switch it on.
  it('syncs paid models that have a zero-data-retention endpoint, as not free', async () => {
    respondWith(
      {
        data: [
          paidToolModel('anthropic/claude-haiku-5.5'),
          paidToolModel('x/no-zdr'),
        ],
      },
      true,
      zdrList('anthropic/claude-haiku-5.5'),
    );

    const result = await service.syncOpenRouter();

    expect(result.synced).toBe(1);
    const [args] = prisma.aiModel.upsert.mock.calls[0] as [
      { create: Record<string, unknown> },
    ];
    expect(args.create).toMatchObject({
      modelId: 'anthropic/claude-haiku-5.5',
      isFree: false,
      enabled: false,
    });
  });

  it('syncs only free models when the ZDR list is unavailable', async () => {
    respondWith(
      { data: [freeToolModel('a/free-1'), paidToolModel('b/paid')] },
      true,
      { data: [] },
    );

    const result = await service.syncOpenRouter();

    expect(result.synced).toBe(1);
  });

  it('switches off an enabled model that stopped being free', async () => {
    prisma.aiModel.findMany.mockResolvedValue([
      { modelId: 'b/was-free', isFree: true, enabled: true },
    ]);
    respondWith(
      { data: [paidToolModel('b/was-free')] },
      true,
      zdrList('b/was-free'),
    );

    await service.syncOpenRouter();

    expect(prisma.aiModel.updateMany).toHaveBeenCalledWith({
      where: { providerSlug: 'openrouter', modelId: { in: ['b/was-free'] } },
      data: { enabled: false, isDefault: false },
    });
  });
});

describe('ModelCatalogService ZDR, defaults and candidates', () => {
  const crouton = {
    id: 'm-crouton',
    providerSlug: 'openrouter',
    modelId: 'stealth/crouton-alpha',
    label: 'Crouton Alpha',
    modality: 'text',
    supportsTools: true,
    enabled: false,
    isDefault: false,
  };
  const XING = 'xingchen-agi/xing4.0-29b-a4b:free';

  function build(rows: Record<string, unknown>[] = []) {
    const tx = {
      aiModel: {
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const prisma = {
      aiModel: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(rows.find((r) => r.id === where.id) ?? null),
        ),
        findMany: jest.fn().mockResolvedValue(rows),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((arg: unknown) =>
        typeof arg === 'function'
          ? (arg as (t: typeof tx) => Promise<unknown>)(tx)
          : Promise.all(arg as Promise<unknown>[]),
      ),
    };
    const service = new ModelCatalogService(prisma as never);
    return { service, prisma, tx };
  }

  let fetchMock: jest.SpyInstance;
  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          data: [{ model_id: XING, supported_parameters: ['tools'] }],
        }),
    } as unknown as Response);
  });
  afterEach(() => fetchMock.mockRestore());

  it('refuses to switch on a model with no ZDR endpoint (the Crouton Alpha 404)', async () => {
    const { service } = build([crouton]);

    await expect(service.setEnabled('m-crouton', true)).rejects.toMatchObject({
      response: { code: 'MODEL_NOT_ZDR' },
    });
  });

  it('flags an already-enabled non-ZDR model in the admin list', async () => {
    const { service } = build([{ ...crouton, enabled: true }]);

    const [row] = await service.listModels();

    expect(row.issue).toMatch(/zero-data-retention/);
  });

  it('never treats OpenRouter’s own router or another provider as non-ZDR', async () => {
    const { service } = build();
    await service.refreshZdr();

    const ref = (providerSlug: string, modelId: string) => ({
      providerSlug,
      modelId,
    });
    expect(service.zdrStatus(ref('openrouter', 'openrouter/free'))).toBe('ok');
    expect(service.zdrStatus(ref('openrouter', 'stealth/crouton-alpha'))).toBe(
      'none',
    );
    expect(service.zdrStatus(ref('groq', 'anything'))).toBe('ok');
  });

  it('disabling the default clears it and promotes the next enabled model', async () => {
    const free = {
      ...crouton,
      id: 'm-free',
      modelId: 'openrouter/free',
      enabled: true,
      isDefault: true,
    };
    const { service, tx } = build([free]);
    tx.aiModel.findFirst
      .mockResolvedValueOnce(null) // no enabled default left
      .mockResolvedValueOnce({ id: 'm-next' }); // the widest enabled one

    await service.setEnabled('m-free', false);

    expect(tx.aiModel.update).toHaveBeenCalledWith({
      where: { id: 'm-free' },
      data: { enabled: false, isDefault: false },
    });
    expect(tx.aiModel.updateMany).toHaveBeenCalledWith({
      where: { providerSlug: 'openrouter', isDefault: true },
      data: { isDefault: false },
    });
    expect(tx.aiModel.update).toHaveBeenCalledWith({
      where: { id: 'm-next' },
      data: { isDefault: true },
    });
  });

  it('enabling a model when the provider has no enabled default makes it the default', async () => {
    const xing = { ...crouton, id: 'm-xing', modelId: XING };
    const { service, tx } = build([xing]);

    await service.setEnabled('m-xing', true);

    expect(tx.aiModel.update).toHaveBeenCalledWith({
      where: { id: 'm-xing' },
      data: { isDefault: true },
    });
  });

  it('candidates skip non-ZDR models and put cooling-down ones last', async () => {
    const { service, prisma } = build();
    await service.refreshZdr();
    const xing = { providerSlug: 'openrouter', modelId: XING };
    prisma.aiModel.findMany.mockResolvedValue([
      { providerSlug: 'openrouter', modelId: 'stealth/crouton-alpha' },
      xing,
      { providerSlug: 'openrouter', modelId: 'openrouter/free' },
    ]);
    service.reportFailure(xing, 'rate-limited');

    const ids = await service.resolveCandidates('openrouter');

    expect(ids).toEqual(['openrouter/free', XING]);
    expect(service.issueFor(xing)).toMatch(/rate-limiting/);
    service.reportSuccess(xing);
    expect(service.issueFor(xing)).toBeNull();
  });
});
