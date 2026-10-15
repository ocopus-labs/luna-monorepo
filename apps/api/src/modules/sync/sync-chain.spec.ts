import { chainVerdict, recordChainVerdict } from './sync-chain';

const H = (n: number) => String(n).padStart(64, '0');

describe('chainVerdict (offline-write-brief §3.3)', () => {
  it('the first command must be seq 1 with an empty prevHash', () => {
    expect(chainVerdict(null, { seq: 1, prevHash: '', hash: H(1) })).toEqual({
      broken: false,
      advance: true,
    });
    expect(chainVerdict(null, { seq: 3, prevHash: H(2), hash: H(3) })).toEqual({
      broken: true,
      advance: true,
    });
  });

  it('the next seq must chain to the stored hash', () => {
    const state = { lastSeq: 4, lastHash: H(4) };
    expect(chainVerdict(state, { seq: 5, prevHash: H(4), hash: H(5) })).toEqual(
      {
        broken: false,
        advance: true,
      },
    );
    expect(
      chainVerdict(state, { seq: 5, prevHash: H(9), hash: H(5) }).broken,
    ).toBe(true);
  });

  it('a gap (deleted commands) breaks the chain but still advances', () => {
    expect(
      chainVerdict(
        { lastSeq: 4, lastHash: H(4) },
        { seq: 7, prevHash: H(6), hash: H(7) },
      ),
    ).toEqual({ broken: true, advance: true });
  });

  it('a resent command below the head must match its neighbours and its first copy', () => {
    const state = { lastSeq: 6, lastHash: H(6) };
    const cmd = { seq: 5, prevHash: H(4), hash: H(5) };
    expect(
      chainVerdict(state, cmd, {
        prev: { hash: H(4) },
        next: { prevHash: H(5) },
      }),
    ).toEqual({ broken: false, advance: false });
    // Edited since seq 6 committed to it.
    expect(chainVerdict(state, cmd, { next: { prevHash: H(55) } }).broken).toBe(
      true,
    );
    expect(chainVerdict(state, cmd, { prev: { hash: H(44) } }).broken).toBe(
      true,
    );
    // The head itself sent again with other content.
    expect(
      chainVerdict(state, { seq: 6, prevHash: H(5), hash: H(66) }).broken,
    ).toBe(true);
    // Unknown neighbours (deferred, never stored): nothing to compare.
    expect(chainVerdict(state, cmd)).toEqual({ broken: false, advance: false });
  });
});

describe('recordChainVerdict', () => {
  it('is one tenant-scoped upsert that never moves the head backwards', async () => {
    const db = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await recordChainVerdict(db as never, {
      deviceId: 'd-1',
      restaurantId: 'r-1',
      seq: 3,
      hash: H(3),
      broken: false,
    });
    const [strings, ...values] = db.$executeRaw.mock.calls[0] as [
      string[],
      ...unknown[],
    ];
    const sql = strings.join('?');
    expect(sql).toContain('ON CONFLICT ("device_id")');
    expect(sql).toContain('GREATEST');
    expect(sql).toContain('WHERE "device_sync_state"."restaurant_id" =');
    expect(values).toEqual(['d-1', 'r-1', 3, H(3), false, 'r-1']);
  });
});
