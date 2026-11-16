import {
  effectiveVisibleFrom,
  isSameOwner,
  restampVisibleFrom,
  showsHistoryBeforeJoin,
  writeHistoryChoice,
} from './visible-from';

const CREATED = new Date('2025-06-01T00:00:00Z');
const JOIN = new Date('2026-09-15T10:30:00Z');
const NOW = new Date('2026-11-17T00:00:00Z');

const facts = (
  ownerId: string | null,
  franchiseOwnerId: string | null,
  joinedAt: Date | null,
  visibleFrom: Date | null,
) => ({ ownerId, franchiseOwnerId, joinedAt, visibleFrom });

describe('ML-1 visible-from rule', () => {
  it('same owner means both ids known and equal', () => {
    expect(isSameOwner('u1', 'u1')).toBe(true);
    expect(isSameOwner('u1', 'u2')).toBe(false);
    expect(isSameOwner(null, null)).toBe(false);
    expect(isSameOwner(undefined, undefined)).toBe(false);
    expect(isSameOwner('', '')).toBe(false);
  });

  it("the franchise owner's own outlet reads from the column", () => {
    expect(effectiveVisibleFrom(facts('o', 'o', JOIN, CREATED), NOW)).toEqual(
      CREATED,
    );
  });

  it("never later than the join, even for the owner's own outlet", () => {
    const later = new Date('2026-10-01T00:00:00Z');
    expect(effectiveVisibleFrom(facts('o', 'o', JOIN, later), NOW)).toEqual(
      JOIN,
    );
  });

  it("another owner's outlet is clipped at the join whatever the column says", () => {
    expect(effectiveVisibleFrom(facts('f', 'o', JOIN, CREATED), NOW)).toEqual(
      JOIN,
    );
  });

  it('fails closed: no stamp reads as the join, no join as now', () => {
    expect(effectiveVisibleFrom(facts('o', 'o', JOIN, null), NOW)).toEqual(
      JOIN,
    );
    expect(effectiveVisibleFrom(facts('f', 'o', null, CREATED), NOW)).toEqual(
      NOW,
    );
    // An unknown franchise owner never counts as the same owner.
    expect(effectiveVisibleFrom(facts('o', null, JOIN, CREATED), NOW)).toEqual(
      JOIN,
    );
  });

  it('history is shown when the window starts at (or before) creation', () => {
    expect(showsHistoryBeforeJoin(CREATED, CREATED)).toBe(true);
    expect(showsHistoryBeforeJoin(JOIN, CREATED)).toBe(false);
    expect(showsHistoryBeforeJoin(null, CREATED)).toBe(false);
  });
});

describe('ML-1 visible-from writers', () => {
  const sqlOf = (call: unknown[]) =>
    (call[0] as TemplateStringsArray).join('?').replace(/\s+/g, ' ');

  it('restamp: one UPDATE by ownership for the named ids, none for no ids', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    expect(await restampVisibleFrom(tx as never, [])).toBe(0);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    await restampVisibleFrom(tx as never, ['b1']);
    const call = tx.$executeRaw.mock.calls[0] as unknown[];
    const sql = sqlOf(call);
    expect(sql).toContain(
      'WHEN b."owner_id" = f."owner_id" THEN b."created_at" ELSE b."franchise_joined_at"',
    );
    expect(sql).toContain('f."id" = b."franchise_id"');
    expect(call[1]).toEqual(['b1']);
  });

  it('history choice: written only while the caller owns the outlet and the franchise', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(0) };
    const n = await writeHistoryChoice(tx as never, {
      businessId: 'b1',
      franchiseId: 'f1',
      ownerId: 'u1',
      show: true,
    });
    expect(n).toBe(0);
    const sql = sqlOf(tx.$executeRaw.mock.calls[0] as unknown[]);
    expect(sql).toContain('b."owner_id" = ?');
    expect(sql).toContain('f."owner_id" = b."owner_id"');
    expect(sql).toContain('b."franchise_id" = ?');
  });
});
