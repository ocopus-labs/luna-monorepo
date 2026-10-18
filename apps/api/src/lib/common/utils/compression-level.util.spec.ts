import { compressionLevel } from './compression-level.util';

describe('compressionLevel (perf PR 2)', () => {
  it('defaults to 1', () => {
    expect(compressionLevel(undefined)).toBe(1);
    expect(compressionLevel('')).toBe(1);
  });
  it('takes 0-9 from the env, ignores anything else', () => {
    expect(compressionLevel('6')).toBe(6);
    expect(compressionLevel('0')).toBe(0);
    expect(compressionLevel('10')).toBe(1);
    expect(compressionLevel('fast')).toBe(1);
    expect(compressionLevel('2.5')).toBe(1);
  });
});
