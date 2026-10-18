import { TtlMemo } from './ttl-memo';

describe('TtlMemo (perf PR 2)', () => {
  let now = 1_000;
  const clock = () => now;
  beforeEach(() => {
    now = 1_000;
  });

  it('keeps a value until its instant, then forgets it', () => {
    const m = new TtlMemo<string>(10, clock);
    m.set('a', 'x', 1_500);
    expect(m.get('a')).toBe('x');
    now = 1_500;
    expect(m.get('a')).toBeUndefined();
  });

  it('never stores a value that is already expired', () => {
    const m = new TtlMemo<string>(10, clock);
    m.set('a', 'x', 1_000);
    expect(m.size).toBe(0);
  });

  it('concurrent misses share one computation; a failure is not kept', async () => {
    const m = new TtlMemo<number>(10, clock);
    let calls = 0;
    let release!: (v: number) => void;
    const compute = () => {
      calls += 1;
      return new Promise<number>((r) => (release = r));
    };
    const a = m.remember('k', compute, () => 2_000);
    const b = m.remember('k', compute, () => 2_000);
    release(7);
    await expect(Promise.all([a, b])).resolves.toEqual([7, 7]);
    expect(calls).toBe(1);
    await expect(m.remember('k', compute, () => 2_000)).resolves.toBe(7);
    expect(calls).toBe(1);

    const failing = jest.fn().mockRejectedValueOnce(new Error('db'));
    await expect(m.remember('f', failing, () => 2_000)).rejects.toThrow('db');
    failing.mockResolvedValueOnce(3);
    await expect(m.remember('f', failing, () => 2_000)).resolves.toBe(3);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('is bounded: the oldest entry goes first', () => {
    const m = new TtlMemo<number>(2, clock);
    m.set('a', 1, 9_000);
    m.set('b', 2, 9_000);
    m.set('c', 3, 9_000);
    expect(m.get('a')).toBeUndefined();
    expect(m.get('b')).toBe(2);
    expect(m.get('c')).toBe(3);
  });

  it('drops one business’s keys by prefix and nobody else’s', () => {
    const m = new TtlMemo<number>(10, clock);
    m.set('r-1|a', 1, 9_000);
    m.set('r-1|b', 2, 9_000);
    m.set('r-12|a', 3, 9_000);
    m.deletePrefix('r-1|');
    expect(m.get('r-1|a')).toBeUndefined();
    expect(m.get('r-12|a')).toBe(3);
  });
});
