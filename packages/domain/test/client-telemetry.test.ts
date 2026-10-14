import { describe, expect, it } from 'vitest';
import { CLIENT_METRIC_MAX_VALUE, isClientMetric, memoryBucket } from '../src/client-telemetry';

describe('client telemetry (READ-06)', () => {
  it('accepts only known names with finite, in-range values', () => {
    expect(isClientMetric({ name: 'img.cache_hits', value: 3 })).toBe(true);
    expect(isClientMetric({ name: 'img.url', value: 3 })).toBe(false);
    expect(isClientMetric({ name: 'rc.writes', value: -1 })).toBe(false);
    expect(isClientMetric({ name: 'rc.writes', value: Number.NaN })).toBe(false);
    expect(isClientMetric({ name: 'rc.writes', value: CLIENT_METRIC_MAX_VALUE + 1 })).toBe(false);
    expect(isClientMetric(null)).toBe(false);
  });

  it('buckets device memory, never the exact figure', () => {
    expect(memoryBucket(undefined)).toBe('unknown');
    expect(memoryBucket(2)).toBe('low');
    expect(memoryBucket(4)).toBe('mid');
    expect(memoryBucket(8)).toBe('high');
  });
});
