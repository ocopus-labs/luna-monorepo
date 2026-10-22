import { backfillBusinessReviews } from './review-backfill';

/**
 * The CX8 backfill's control flow (the SQL itself runs on pos_test in
 * test/reviews-cx8.e2e-spec.ts): a dry run never writes, batches stop at a
 * short one, nothing due means no INSERT.
 */
describe('backfillBusinessReviews', () => {
  const db = (due: number, batches: number[]) => ({
    $queryRaw: jest.fn().mockResolvedValue([{ n: due }]),
    $executeRaw: jest.fn((...args: unknown[]) =>
      Promise.resolve(args.length ? (batches.shift() ?? 0) : 0),
    ),
  });

  it('a dry run counts only', async () => {
    const d = db(7, []);
    await expect(
      backfillBusinessReviews(d as never, { dryRun: true }),
    ).resolves.toEqual({ due: 7, inserted: 0, batches: 0, dryRun: true });
    expect(d.$executeRaw).not.toHaveBeenCalled();
  });

  it('nothing due: no insert', async () => {
    const d = db(0, []);
    await backfillBusinessReviews(d as never);
    expect(d.$executeRaw).not.toHaveBeenCalled();
  });

  it('inserts in batches until a short one', async () => {
    const d = db(5, [2, 2, 1]);
    await expect(
      backfillBusinessReviews(d as never, { batchSize: 2 }),
    ).resolves.toEqual({ due: 5, inserted: 5, batches: 3, dryRun: false });
  });

  it('skips orders that already have a review and moves the JSON (clears what it copied)', async () => {
    const d = db(1, [1]);
    await backfillBusinessReviews(d as never);
    const sql = (d.$executeRaw.mock.calls[0][0] as readonly string[]).join('?');
    expect(sql).toContain('ON CONFLICT ("order_id") DO NOTHING');
    expect(sql).toContain("'private', 'backfill'");
    expect(sql).toContain('UPDATE "orders" o SET "feedback" = NULL');
    expect(sql).toContain('FROM moved m');
    expect(sql).not.toMatch(/DELETE/i);
  });
});
