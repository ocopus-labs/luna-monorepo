import { BUSINESS_TYPE_CONFIGS, LAUNCH_CONFIG, getFeatureLabel, menuTemplatesFor } from '@ocopus/domain';
import { CLAIMED_SLUGS } from '../content/claims';

/**
 * What the app sets up for each launch business type, read from the domain
 * configs (`BUSINESS_TYPE_CONFIGS`, `menuTemplatesFor`), so a use-case page
 * states real differences rather than a cloned page with a word swapped.
 * Only claimed (shipped) modules are listed; delivery stays out (D5).
 */
export interface TypeFacts {
  readonly onByDefault: readonly string[];
  readonly canSwitchOn: readonly string[];
  readonly notOffered: readonly string[];
  readonly templates: readonly string[];
}

const HIDDEN = new Set<string>([...LAUNCH_CONFIG.deferredFeatures, 'delivery']);

export function typeFacts(type: string): TypeFacts {
  const cfg = BUSINESS_TYPE_CONFIGS[type];
  if (!cfg) throw new Error(`unknown business type ${type}`);
  const label = (s: string) => getFeatureLabel(s, type);
  const on = [...cfg.coreFeatures, ...cfg.defaultExtras].filter((s) => CLAIMED_SLUGS.has(s));
  const can = cfg.availableFeatures.filter((s) => !on.includes(s) && !HIDDEN.has(s) && CLAIMED_SLUGS.has(s));
  const offered = new Set([...cfg.coreFeatures, ...cfg.availableFeatures]);
  // Plan-only features (full analytics) come with the plan for every type.
  const notOffered = [...CLAIMED_SLUGS].filter((s) => !offered.has(s) && s !== 'full-analytics');
  return {
    onByDefault: on.map(label),
    canSwitchOn: can.map(label),
    notOffered: notOffered.map(label),
    templates: menuTemplatesFor(type).map((t) => t.label),
  };
}
