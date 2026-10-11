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

  const respondWith = (body: unknown, ok = true) => {
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok,
      status: ok ? 200 : 500,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    } as unknown as Response);
  };

  beforeEach(() => {
    prisma = {
      aiModel: {
        upsert: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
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
});
