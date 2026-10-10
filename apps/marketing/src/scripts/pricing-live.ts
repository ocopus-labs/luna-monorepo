import { parsePlanCatalog, type Plan } from '@ocopus/client-core';
import { limitLabel, priceLabel } from '../lib/price-format';

/**
 * Browser revalidation of the build's prices (marketing-brief §4.4). Fetches
 * the anonymous plan list once on view (no credentials; the API caches it),
 * then:
 *  - build had prices and they still match → nothing changes;
 *  - an amount changed → it is replaced in place (tabular figures, so no
 *    layout shift) and `pricing_stale` is logged so we know to rebuild;
 *  - build had no prices → the amounts are filled in and the unavailable
 *    notice goes away; on failure the notice stays and Retry tries again.
 */

type Track = (name: string, props?: Record<string, string>) => void;

const PLANS_PATH = '/api/v1/subscription/plans';

async function load(api: string): Promise<readonly Plan[] | null> {
  try {
    const res = await fetch(new URL(PLANS_PATH, api), {
      credentials: 'omit',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const plans = parsePlanCatalog(await res.json()).plans;
    return plans.length ? plans : null;
  } catch {
    return null;
  }
}

function apply(root: HTMLElement, plans: readonly Plan[]): boolean {
  let changed = false;
  const set = (el: Element | null, text: string) => {
    if (el && el.textContent !== text) {
      el.textContent = text;
      changed = true;
    }
  };
  for (const p of plans) {
    for (const card of root.querySelectorAll<HTMLElement>(`[data-plan="${CSS.escape(p.slug)}"]`)) {
      set(card.querySelector('[data-price]'), priceLabel(p));
      set(card.querySelector('[data-limit="maxOrdersPerMonth"]'), limitLabel(p.limits.maxOrdersPerMonth));
      set(card.querySelector('[data-limit="maxTeamMembers"]'), limitLabel(p.limits.maxTeamMembers));
    }
  }
  return changed;
}

export async function revalidate(root: HTMLElement, track: Track): Promise<void> {
  const api = root.dataset.api;
  const built = root.dataset.state === 'build';
  const notice = root.querySelector<HTMLElement>('[data-prices-unavailable]');
  const retry = root.querySelector<HTMLButtonElement>('[data-retry]');
  const isPage = root.dataset.pricing === 'page';

  const run = async (): Promise<void> => {
    if (retry) {
      retry.disabled = true;
      retry.textContent = 'Trying again…';
    }
    const plans = api ? await load(api) : null;
    if (retry) {
      retry.disabled = false;
      retry.textContent = 'Retry';
    }
    if (!plans) {
      if (isPage) track('pricing_view', { prices: built ? 'build' : 'unavailable' });
      return;
    }
    const changed = apply(root, plans);
    if (built && changed) track('pricing_stale');
    if (!built) {
      root.dataset.state = 'live';
      if (notice) notice.hidden = true;
    }
    if (isPage) track('pricing_view', { prices: built && !changed ? 'build' : 'live' });
  };

  if (retry) {
    retry.hidden = false;
    retry.addEventListener('click', () => void run());
  }
  await run();
}
