import type { ZdrStatus } from './model-health';

/** Shape of the entries returned by https://openrouter.ai/api/v1/models. */
export interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  supported_parameters?: string[];
}

const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

/** The public models list (no key), or null with a reason logged. */
export async function fetchOpenRouterModels(
  warn: (line: string) => void,
): Promise<OpenRouterModel[] | null> {
  try {
    const res = await fetch(OPENROUTER_MODELS_URL, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      warn(`OpenRouter model sync failed: HTTP ${res.status}`);
      return null;
    }
    const payload = (await res.json()) as { data?: OpenRouterModel[] };
    return payload.data ?? [];
  } catch (e) {
    warn(
      `OpenRouter model sync failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}

/** Pricing values are strings ('0'), not numbers — compare as strings. */
export function isFreeModel(m: OpenRouterModel): boolean {
  return m.pricing?.prompt === '0' && m.pricing?.completion === '0';
}

/**
 * The models worth listing: tool-capable (the assistant is useless without
 * tool calls), and either free, or paid with a zero-data-retention endpoint.
 * A paid model outside the ZDR list could never be called, so listing it
 * would only offer a switch that cannot work. Without the ZDR list
 * (`zdrKnown` false) only free models are listed.
 */
export function usableOpenRouterModels(
  all: readonly OpenRouterModel[],
  zdr: { known: boolean; status: (modelId: string) => ZdrStatus },
): OpenRouterModel[] {
  return all.filter((m) => {
    if (!m.supported_parameters?.includes('tools')) return false;
    if (isFreeModel(m)) return true;
    return zdr.known && zdr.status(m.id) === 'ok';
  });
}

/**
 * Models an admin switched on while they were free that are now paid: they
 * must not start charging without anyone deciding to pay for them.
 */
export function enabledModelsNowPaid(
  usable: readonly OpenRouterModel[],
  before: readonly { modelId: string; isFree: boolean; enabled: boolean }[],
): string[] {
  const previous = new Map(before.map((r) => [r.modelId, r]));
  return usable
    .filter((m) => !isFreeModel(m))
    .filter((m) => {
      const row = previous.get(m.id);
      return row?.isFree === true && row.enabled;
    })
    .map((m) => m.id);
}
