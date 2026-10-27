import { parsePlanCatalog, type Plan, type PlanLimit } from '@ocopus/client-core';
import { assistantCell, limitCell, limitLabel, planDevices, priceView, type Interval } from '../lib/price-format';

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

interface Live {
  readonly plans: readonly Plan[];
  readonly devices: Readonly<Record<string, PlanLimit>>;
}

async function load(api: string): Promise<Live | null> {
  try {
    const res = await fetch(new URL(PLANS_PATH, api), {
      credentials: 'omit',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const plans = parsePlanCatalog(raw).plans;
    return plans.length ? { plans, devices: planDevices(raw) } : null;
  } catch {
    return null;
  }
}

function apply(root: HTMLElement, { plans, devices }: Live): boolean {
  let changed = false;
  const set = (el: Element | null, text: string) => {
    if (el && el.textContent !== text) {
      el.textContent = text;
      changed = true;
    }
  };
  for (const p of plans) {
    for (const card of root.querySelectorAll<HTMLElement>(`[data-plan="${CSS.escape(p.slug)}"]`)) {
      if (p.contactSales) continue; // Enterprise's row is static copy (its anchor is a constant), never a live figure.
      for (const iv of ['yearly', 'monthly'] as const satisfies readonly Interval[]) {
        const v = priceView(p, iv);
        set(card.querySelector(`[data-price="${iv}"]`), v.amount);
        set(card.querySelector(`[data-detail="${iv}"]`), v.detail);
        const per = card.querySelector<HTMLElement>(`[data-per="${iv}"]`);
        if (per) per.hidden = !v.perMonth;
      }
      set(card.querySelector('[data-limit="maxOrdersPerMonth"]'), limitLabel(p.limits.maxOrdersPerMonth));
      set(card.querySelector('[data-limit="maxTeamMembers"]'), limitLabel(p.limits.maxTeamMembers));
      set(card.querySelector('[data-limit="maxDevices"]'), limitCell(devices[p.slug]));
      set(card.querySelector('[data-limit="assistantMessages"]'), assistantCell(p.assistantMessages));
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

  const msg = root.querySelector<HTMLElement>('[data-retry-msg]');
  const say = (text: string) => {
    if (msg) msg.textContent = text;
  };

  // `fromRetry`: a person pressed Retry, so the outcome is announced and focus
  // is kept (aria-disabled, not `disabled`, which would drop focus to <body>).
  const run = async (fromRetry = false): Promise<void> => {
    if (retry?.getAttribute('aria-disabled') === 'true') return;
    retry?.setAttribute('aria-disabled', 'true');
    if (fromRetry) say('Checking prices…');
    const live = api ? await load(api) : null;
    retry?.removeAttribute('aria-disabled');
    if (!live) {
      if (fromRetry) say('Prices are still unavailable. Try again in a minute.');
      if (isPage && !fromRetry) track('pricing_view', { prices: built ? 'build' : 'unavailable' });
      return;
    }
    const changed = apply(root, live);
    if (built && changed) track('pricing_stale');
    if (!built) {
      root.dataset.state = 'live';
      if (fromRetry) {
        say('Prices updated.');
        root.querySelector<HTMLElement>('.plan [tabindex="-1"]')?.focus();
      }
      if (notice) notice.hidden = true;
    }
    if (isPage && !fromRetry) track('pricing_view', { prices: built && !changed ? 'build' : 'live' });
  };

  if (retry) {
    retry.hidden = false;
    retry.addEventListener('click', () => void run(true));
  }
  await run();
}
