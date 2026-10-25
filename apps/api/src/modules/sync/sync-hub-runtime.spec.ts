// CAT-9 (§3.6, Q10, risk R10): a hub whose runtime predates variants may have
// priced variant lines at the item price while it was authority; for a
// business that sells by variant its relayed batches are refused.
import { ForbiddenException } from '@nestjs/common';
import { SyncService } from './sync.service';

type Check = (businessId: string, appVersion: unknown) => Promise<void>;

function service(hasVariants: boolean) {
  const $queryRaw = jest.fn(() => Promise.resolve([{ hasVariants }]));
  const svc = new SyncService({ $queryRaw } as never, {} as never, {} as never);
  const check = (
    svc as unknown as { assertHubRuntime: Check }
  ).assertHubRuntime.bind(svc) as Check;
  return { check, $queryRaw };
}

describe('SyncService.assertHubRuntime (CAT-9)', () => {
  it('refuses an old hub (no header / below 2) for a business with variants', async () => {
    for (const header of [undefined, '1', 'garbage']) {
      const { check } = service(true);
      await expect(check('b-1', header)).rejects.toMatchObject({
        constructor: ForbiddenException,
        response: { code: 'HUB_RUNTIME_OUTDATED' },
      });
    }
  });

  it('lets an old hub relay for a business without variants', async () => {
    const { check } = service(false);
    await expect(check('b-1', undefined)).resolves.toBeUndefined();
  });

  it('lets a CAT-9 hub relay without asking the database', async () => {
    const { check, $queryRaw } = service(true);
    await expect(check('b-1', '2')).resolves.toBeUndefined();
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it('scopes the variant check to the business (catalog scope CTE)', async () => {
    const { check, $queryRaw } = service(false);
    await check('b-42', '1');
    const sql = $queryRaw.mock.calls[0] as unknown as [
      { values: unknown[]; strings?: string[] },
    ];
    expect(JSON.stringify(sql[0])).toContain('catalog_scope');
    expect(sql[0].values).toContain('b-42');
  });
});
