// UI-4g shots only (deleted before the PR): `SEED=1` seeds the phase C revenue story, `SEED=0` clears it.
import { test } from '@playwright/test';
import { clearRevenueSeed, seedRevenue } from './revenue-fixtures';
test('ui4g revenue seed', async () => {
  test.setTimeout(600_000);
  await clearRevenueSeed();
  if (process.env.SEED === '1') await seedRevenue();
});
