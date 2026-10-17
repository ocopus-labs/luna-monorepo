import { RETENTION_SWEEPS, type RetentionSweepId } from '@ocopus/domain';

/**
 * `RETENTION_ENABLE` (compliance PR-3) gates every retention sweep and the
 * tenant offboarding purge:
 *
 * - unset / `off` (the default, everywhere): nothing runs. The live preview
 *   points at a database with real businesses, and `.env` there says
 *   `NODE_ENV=production`, so the default can't key off `NODE_ENV`.
 * - `dry-run`: every sweep counts what it would change and logs the counts;
 *   no row is written and no notice is sent.
 * - `on`: sweeps run. Set it in production only.
 *
 * `RETENTION_ONLY` (optional, comma-separated sweep ids) limits a run to
 * those sweeps, e.g. `RETENTION_ONLY=staff-sessions,notification-logs`.
 */
export type RetentionMode = 'off' | 'dry-run' | 'on';

export function retentionMode(
  env: NodeJS.ProcessEnv = process.env,
): RetentionMode {
  const v = (env.RETENTION_ENABLE ?? '').trim().toLowerCase();
  if (v === 'on' || v === 'true' || v === '1') return 'on';
  if (v === 'dry-run' || v === 'dryrun' || v === 'dry') return 'dry-run';
  return 'off';
}

export function retentionOnly(
  env: NodeJS.ProcessEnv = process.env,
): Set<RetentionSweepId> | null {
  const raw = (env.RETENTION_ONLY ?? '').trim();
  if (!raw) return null;
  const known = new Set<string>(RETENTION_SWEEPS);
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is RetentionSweepId => known.has(s));
  return new Set(ids);
}

/** Options every sweep takes. */
export interface SweepOptions {
  dryRun: boolean;
  /** Rows per statement (one short transaction each). */
  batchSize: number;
  /** Statements per sweep per run; the rest waits for the next run. */
  maxBatches: number;
}

export const DEFAULT_SWEEP_OPTIONS: SweepOptions = {
  dryRun: false,
  batchSize: 500,
  maxBatches: 40,
};

/** What a sweep did. Counts only: never an id, name, phone or address. */
export interface SweepResult {
  sweep: RetentionSweepId;
  dryRun: boolean;
  /** Rows (or businesses) due at the start of the run. */
  due: number;
  /** Rows changed or deleted (0 in a dry run). */
  affected: number;
  batches: number;
  /** True when maxBatches stopped it with rows still due. */
  capped: boolean;
  /** Extra per-sweep counts (e.g. notices sent, businesses offboarded). */
  detail?: Record<string, number>;
}

export const DAY_MS = 86_400_000;

export const daysBefore = (now: Date, days: number): Date =>
  new Date(now.getTime() - days * DAY_MS);
