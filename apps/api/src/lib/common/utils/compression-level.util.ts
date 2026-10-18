/**
 * zlib level for API responses: `COMPRESSION_LEVEL` (0-9), default 1 (perf
 * PR 2, throughput-tuning §8.7: ~3x less CPU than the default 6 for JSON, at
 * ~5-10 % larger bodies).
 */
export function compressionLevel(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined &&
    raw.trim() !== '' &&
    Number.isInteger(n) &&
    n >= 0 &&
    n <= 9
    ? n
    : 1;
}
