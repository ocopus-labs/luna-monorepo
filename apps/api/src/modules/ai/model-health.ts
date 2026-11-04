import {
  COOLDOWN_MS,
  MODEL_FAILURE_TEXT,
  type ModelFailureReason,
} from './model-fallback';

/** One model of one provider. */
export interface ModelRef {
  providerSlug: string;
  modelId: string;
}

/** Whether a model can be reached under the zero-data-retention routing. */
export type ZdrStatus = 'ok' | 'none' | 'unknown';

export const NOT_ZDR_TEXT =
  'No zero-data-retention endpoint on OpenRouter, so the assistant can’t send business data to it.';

const OPENROUTER_ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr';
/** The ZDR list changes when providers change terms: hours, not seconds. */
const ZDR_TTL_MS = 6 * 60 * 60_000;

interface OpenRouterZdrEndpoint {
  model_id?: string;
  supported_parameters?: string[];
}

/** Model ids from `/endpoints/zdr` that have a tool-capable endpoint. */
export function zdrToolModelIds(
  endpoints: readonly OpenRouterZdrEndpoint[],
): Set<string> {
  const ids = new Set<string>();
  for (const e of endpoints) {
    if (typeof e.model_id !== 'string') continue;
    if (e.supported_parameters?.includes('tools')) ids.add(e.model_id);
  }
  return ids;
}

/**
 * OpenRouter's zero-data-retention list (compliance PR-1).
 *
 * Every OpenRouter request carries `provider.zdr: true`
 * (`providerPrivacyBody`), so a model outside this list is answered with a
 * 404 "No endpoints found matching your data policy". Public endpoint, no
 * key; a failed fetch keeps the last good list.
 */
export class ZdrRegistry {
  private ids: ReadonlySet<string> | null = null;
  private at = 0;
  private loading: Promise<boolean> | null = null;

  constructor(private readonly warn: (line: string) => void) {}

  async refresh(): Promise<boolean> {
    try {
      const res = await fetch(OPENROUTER_ZDR_URL, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.warn(`OpenRouter ZDR list fetch failed: HTTP ${res.status}`);
        return false;
      }
      const body = (await res.json()) as { data?: OpenRouterZdrEndpoint[] };
      const ids = zdrToolModelIds(body.data ?? []);
      if (!ids.size) {
        this.warn('OpenRouter ZDR list came back empty; keeping the last one.');
        return false;
      }
      this.ids = ids;
      this.at = Date.now();
      return true;
    } catch (e) {
      this.warn(
        `OpenRouter ZDR list fetch failed: ${e instanceof Error ? e.name : 'error'}`,
      );
      return false;
    }
  }

  /** Refresh when stale; concurrent callers share one fetch. */
  ensureFresh(): Promise<boolean> {
    if (this.ids && Date.now() - this.at < ZDR_TTL_MS) {
      return Promise.resolve(true);
    }
    this.loading ??= this.refresh().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /**
   * Other providers take no per-request data policy, and OpenRouter's own
   * routers (`openrouter/free`, `openrouter/auto`) choose an endpoint within
   * the policy we send, so neither can fail the filter on its own account.
   */
  status(ref: ModelRef): ZdrStatus {
    if (ref.providerSlug !== 'openrouter') return 'ok';
    if (ref.modelId.startsWith('openrouter/')) return 'ok';
    if (!this.ids) return 'unknown';
    return this.ids.has(ref.modelId) ? 'ok' : 'none';
  }
}

interface Failure {
  reason: ModelFailureReason;
  at: Date;
  until: number;
}

/**
 * Recent model failures, for the fallback cooldown and Admin › AI.
 *
 * In memory on purpose: a cooldown is minutes long, and a restart that
 * forgets one costs a single failed attempt before it is learned again.
 */
export class ModelHealth {
  private readonly failures = new Map<string, Failure>();

  private key(ref: ModelRef): string {
    return `${ref.providerSlug}/${ref.modelId}`;
  }

  fail(ref: ModelRef, reason: ModelFailureReason): void {
    this.failures.set(this.key(ref), {
      reason,
      at: new Date(),
      until: Date.now() + COOLDOWN_MS[reason],
    });
  }

  recover(ref: ModelRef): void {
    this.failures.delete(this.key(ref));
  }

  private active(ref: ModelRef): Failure | null {
    const f = this.failures.get(this.key(ref));
    return f && f.until > Date.now() ? f : null;
  }

  coolingDown(ref: ModelRef): boolean {
    return this.active(ref) !== null;
  }

  describe(ref: ModelRef): string | null {
    const f = this.active(ref);
    if (!f) return null;
    return `Last request failed at ${f.at.toISOString().slice(11, 16)} UTC: ${MODEL_FAILURE_TEXT[f.reason]} Skipped for now; the next one in line answers.`;
  }
}
