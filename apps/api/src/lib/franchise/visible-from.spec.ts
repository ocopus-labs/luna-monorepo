import {
  effectiveVisibleFrom,
  historyFloor,
  isSameOwner,
  restampVisibleFrom,
  showsHistoryBeforeJoin,
  writeHistoryChoice,
} from './visible-from';

const CREATED = new Date('2025-06-01T00:00:00Z');
const BOUGHT = new Date('2026-03-01T00:00:00Z');
const JOIN = new Date('2026-09-15T10:30:00Z');
const NOW = new Date('2026-11-17T00:00:00Z');

/** Outlet `o`'s facts in a franchise owned by `fo`. */
const facts = (
  [o, fo]: [string | null, string | null],
  joinedAt: Date | null,
  visibleFrom: Date | null,
  ownerSince: Date | null = null,
) => ({
  ownerId: o,
  franchiseOwnerId: fo,
  joinedAt,
  visibleFrom,
  createdAt: CREATED,
  ownerSince,
});

describe('ML-1 visible-from rule', () => {
  it('same owner means both ids known and equal', () => {
    expect(isSameOwner('u1', 'u1')).toBe(true);
    expect(isSameOwner('u1', 'u2')).toBe(false);
    expect(isSameOwner(null, null)).toBe(false);
    expect(isSameOwner(undefined, undefined)).toBe(false);
    expect(isSameOwner('', '')).toBe(false);
  });

  it("the floor is the later of creation and the current owner's start", () => {
    expect(historyFloor({ createdAt: CREATED })).toEqual(CREATED);
    expect(historyFloor({ createdAt: CREATED, ownerSince: null })).toEqual(
      CREATED,
    );
    expect(historyFloor({ createdAt: CREATED, ownerSince: BOUGHT })).toEqual(
      BOUGHT,
    );
    // A stamp before creation (bad data) never reads earlier than creation.
    const early = new Date('2020-01-01T00:00:00Z');
    expect(historyFloor({ createdAt: CREATED, ownerSince: early })).toEqual(
      CREATED,
    );
  });

  it("the franchise owner's own outlet reads from the column", () => {
    expect(effectiveVisibleFrom(facts(['o', 'o'], JOIN, CREATED), NOW)).toEqual(
      CREATED,
    );
  });

  it("never before the current owner's time, whatever the column says", () => {
    // Bought after creation: the column at creation still reads from the
    // purchase, never the previous owner's time.
    expect(
      effectiveVisibleFrom(facts(['o', 'o'], JOIN, CREATED, BOUGHT), NOW),
    ).toEqual(BOUGHT);
    // Bought after it joined: later than the join.
    const late = new Date('2026-10-01T00:00:00Z');
    expect(
      effectiveVisibleFrom(facts(['o', 'o'], JOIN, CREATED, late), NOW),
    ).toEqual(late);
  });

  it("another owner's outlet is clipped at the join whatever the column says", () => {
    expect(effectiveVisibleFrom(facts(['f', 'o'], JOIN, CREATED), NOW)).toEqual(
      JOIN,
    );
  });

  it('fails closed: no stamp reads as the join, no join as now', () => {
    expect(effectiveVisibleFrom(facts(['o', 'o'], JOIN, null), NOW)).toEqual(
      JOIN,
    );
    expect(effectiveVisibleFrom(facts(['f', 'o'], null, CREATED), NOW)).toEqual(
      NOW,
    );
    // An unknown franchise owner never counts as the same owner.
    expect(
      effectiveVisibleFrom(facts(['o', null], JOIN, CREATED), NOW),
    ).toEqual(JOIN);
  });

  it('history is shown when the window starts before the join', () => {
    expect(showsHistoryBeforeJoin(CREATED, JOIN)).toBe(true);
    expect(showsHistoryBeforeJoin(JOIN, JOIN)).toBe(false);
    expect(showsHistoryBeforeJoin(null, JOIN)).toBe(false);
    expect(showsHistoryBeforeJoin(CREATED, null)).toBe(false);
  });
});

/** A nested `Prisma.sql` fragment's text, else a `?` placeholder. */
const fragmentSql = (x: unknown): string =>
  typeof x === 'object' && x !== null && 'sql' in x && 'values' in x
    ? String((x as { sql: string }).sql)
    : '?';

describe('ML-1 visible-from writers', () => {
  /** The statement's text with nested fragments inlined (values as `?`). */
  const sqlOf = (call: unknown[]) => {
    const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
    return strings
      .map(
        (part, i) => part + (i < values.length ? fragmentSql(values[i]) : ''),
      )
      .join('')
      .replace(/\s+/g, ' ');
  };
  const FLOOR =
    'GREATEST(b."created_at", COALESCE(b."owner_since", b."created_at"))';

  it('restamp: one UPDATE by ownership and floor for the named ids, none for no ids', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    expect(await restampVisibleFrom(tx as never, [])).toBe(0);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    await restampVisibleFrom(tx as never, ['b1']);
    const call = tx.$executeRaw.mock.calls[0] as unknown[];
    const sql = sqlOf(call);
    expect(sql).toContain(
      'WHEN b."owner_id" <> f."owner_id" THEN b."franchise_joined_at"',
    );
    expect(sql).toContain(
      `WHEN b."franchise_relation" = 'franchisee' THEN GREATEST(b."franchise_joined_at", ${FLOOR})`,
    );
    expect(sql).toContain(`ELSE ${FLOOR}`);
    expect(sql).toContain('f."id" = b."franchise_id"');
    expect(call.at(-1)).toEqual(['b1']);
  });

  it('history choice: on = the floor, off = the join; only while the caller owns outlet and brand', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(0) };
    const n = await writeHistoryChoice(tx as never, {
      businessId: 'b1',
      franchiseId: 'f1',
      ownerId: 'u1',
      show: true,
    });
    expect(n).toBe(0);
    const sql = sqlOf(tx.$executeRaw.mock.calls[0] as unknown[]);
    expect(sql).toContain(`WHEN ? THEN ${FLOOR}`);
    expect(sql).toContain(`ELSE GREATEST(b."franchise_joined_at", ${FLOOR})`);
    expect(sql).toContain('b."owner_id" = ?');
    expect(sql).toContain('f."owner_id" = b."owner_id"');
    expect(sql).toContain('b."franchise_id" = ?');
  });
});
