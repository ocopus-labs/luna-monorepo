import { parsePlanCatalog, type PlanCatalog, type PlanLimit } from '@ocopus/client-core';
import { planDevices } from './price-format';

/**
 * Live plans (marketing-brief §4.4, D7). The build fetches
 * `GET /api/v1/subscription/plans` (anonymous, cached 300 s by the API),
 * parses it with client-core's `parsePlanCatalog`, and renders the amounts
 * into static HTML. The browser revalidates on view (src/scripts/pricing-live.ts).
 *
 * There are no fallback prices anywhere: a failed fetch renders "Prices are
 * temporarily unavailable", and a production build fails unless
 * `ALLOW_PRICELESS_BUILD=1`.
 */

export const PLANS_PATH = '/api/v1/subscription/plans';

/** `trial` on the plans response (MKT-BE-2). `null` means trials are off. */
export interface TrialInfo {
  readonly days: number;
  readonly planSlug: string;
}

export type PlansSnapshot =
  | {
      readonly status: 'ok';
      readonly catalog: PlanCatalog;
      readonly trial: TrialInfo | null;
      /** Paired devices by plan slug (pricing v3); a plan the API sent no limit for is absent. */
      readonly devices: Readonly<Record<string, PlanLimit>>;
    }
  | { readonly status: 'unavailable'; readonly reason: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The trial the API reports. A response without the field (an API from before
 * MKT-BE-2) falls back to the build's `PUBLIC_TRIAL_DAYS` on Pro; an explicit
 * `null` means trials are off, and the copy switches to "Start free".
 */
export function parseTrial(raw: unknown, fallbackDays: number): TrialInfo | null {
  if (!isRecord(raw) || !('trial' in raw)) return { days: fallbackDays, planSlug: 'pro' };
  const t = raw.trial;
  if (t === null) return null;
  if (
    isRecord(t) &&
    typeof t.days === 'number' &&
    Number.isInteger(t.days) &&
    t.days > 0 &&
    typeof t.planSlug === 'string' &&
    t.planSlug
  ) {
    return { days: t.days, planSlug: t.planSlug };
  }
  return { days: fallbackDays, planSlug: 'pro' };
}

export interface FetchPlansOptions {
  readonly timeoutMs?: number;
  readonly retries?: number;
  readonly fetchImpl?: typeof fetch;
  readonly trialDaysFallback?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export async function fetchPlans(apiOrigin: string | null, opts: FetchPlansOptions = {}): Promise<PlansSnapshot> {
  if (!apiOrigin) return { status: 'unavailable', reason: 'API_ORIGIN is not set' };
  const { timeoutMs = 5000, retries = 2, fetchImpl = fetch, trialDaysFallback = 14 } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let reason = 'unknown error';
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(400 * attempt);
    try {
      const res = await fetchImpl(new URL(PLANS_PATH, apiOrigin), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        reason = `HTTP ${res.status}`;
        continue;
      }
      const raw: unknown = await res.json();
      const catalog = parsePlanCatalog(raw);
      if (catalog.plans.length === 0) {
        reason = 'the API returned no plans';
        continue;
      }
      return { status: 'ok', catalog, trial: parseTrial(raw, trialDaysFallback), devices: planDevices(raw) };
    } catch (e) {
      reason = e instanceof Error ? e.message : String(e);
    }
  }
  return { status: 'unavailable', reason };
}

let cached: Promise<PlansSnapshot> | null = null;

/**
 * The build's one snapshot, shared by /pricing, the home price band and the
 * JSON-LD. Throws in a production build when prices couldn't be fetched,
 * unless `ALLOW_PRICELESS_BUILD` is set.
 */
export function plansForBuild(cfg: {
  apiOrigin: string | null;
  trialDaysFallback: number;
  allowPricelessBuild: boolean;
  production: boolean;
}): Promise<PlansSnapshot> {
  cached ??= fetchPlans(cfg.apiOrigin, { trialDaysFallback: cfg.trialDaysFallback }).then((snap) => {
    if (snap.status === 'unavailable') {
      const msg = `Plans fetch failed (${snap.reason}).`;
      if (cfg.production && !cfg.allowPricelessBuild) {
        throw new Error(
          `${msg} A production build refuses to ship without prices. Set API_ORIGIN, or ALLOW_PRICELESS_BUILD=1 to build the "Prices are temporarily unavailable" state on purpose.`,
        );
      }
      console.warn(`[plans] ${msg} Rendering the unavailable state.`);
    }
    return snap;
  });
  return cached;
}
