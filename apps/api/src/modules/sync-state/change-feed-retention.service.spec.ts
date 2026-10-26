import { ChangeFeedRetentionService } from './change-feed-retention.service';

jest.mock('src/lib/sync', () => ({
  pruneChangeLog: jest.fn().mockResolvedValue(0),
}));

/**
 * RX-17b: the price-book sweep keeps a full book while a kept v3 delta row
 * is based on it (the real statement runs against Postgres in
 * test/catalog-price-book-delta.e2e-spec.ts).
 */
describe('ChangeFeedRetentionService.sweep: menu_revisions', () => {
  const sweep = async () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const prisma = {
      $executeRaw: jest.fn((strings: string[], ...values: unknown[]) => {
        calls.push({ sql: strings.join('?'), values });
        return Promise.resolve(0);
      }),
    };
    const now = new Date('2026-10-26T00:00:00Z');
    await new ChangeFeedRetentionService(prisma as never).sweep(now);
    return { calls, now };
  };

  it('deletes a superseded version only when no kept delta row is based on it', async () => {
    const { calls } = await sweep();
    const del = calls.find((c) =>
      c.sql.includes('DELETE FROM "menu_revisions"'),
    );
    expect(del).toBeDefined();
    const sql = del!.sql.replace(/\s+/g, ' ');
    // Expired: a newer version has been in force for the retention window.
    expect(sql).toMatch(
      /WHERE EXISTS \( SELECT 1 FROM "menu_revisions" n WHERE n\."business_id" = m\."business_id" AND n\."revision" > m\."revision" AND n\."published_at" < \?/,
    );
    // ...and not the base of a row that is itself kept (same business).
    expect(sql).toMatch(
      /AND NOT EXISTS \( SELECT 1 FROM "menu_revisions" k WHERE k\."business_id" = m\."business_id" AND k\."base_revision" = m\."revision" AND NOT EXISTS \( SELECT 1 FROM "menu_revisions" n WHERE n\."business_id" = k\."business_id" AND n\."revision" > k\."revision" AND n\."published_at" < \?/,
    );
    // Both cutoffs are the same instant.
    expect(del!.values).toHaveLength(2);
    expect(del!.values[0]).toEqual(del!.values[1]);
  });
});
