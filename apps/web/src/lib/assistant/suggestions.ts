import { USER_ROLES } from '@ocopus/domain/browser';

/**
 * The four suggestion chips on an empty assistant (assistant brief §5.1),
 * chosen by role and enabled features from a fixed list. STAFF never get a
 * money question (D3): no sales, revenue, payments or costs.
 */

interface Suggestion {
  text: string;
  /** Feature slug the question needs; omitted for any business. */
  feature?: string;
  /** Asks about money aggregates: never offered to STAFF. */
  money?: boolean;
}

const SUGGESTIONS: readonly Suggestion[] = [
  { text: 'How did yesterday compare to last Tuesday?', feature: 'analytics', money: true },
  { text: 'Which items are running low?', feature: 'inventory' },
  { text: 'What were the best sellers this week?', feature: 'analytics', money: true },
  { text: 'Which tables are waiting for bills?', feature: 'tables' },
  { text: 'Which orders are still being prepared?', feature: 'orders' },
  { text: 'Who is on shift today?', feature: 'team' },
  { text: 'Any reservations for tonight?', feature: 'reservations' },
  { text: 'Which menu items are switched off?', feature: 'menu' },
];

export function suggestionsFor(
  role: string,
  enabledFeatures: readonly string[],
  count = 4,
): string[] {
  const staffLike = role === USER_ROLES.STAFF;
  const enabled = new Set(enabledFeatures);
  return SUGGESTIONS.filter((s) => !(staffLike && s.money))
    .filter((s) => !s.feature || enabled.has(s.feature))
    .slice(0, count)
    .map((s) => s.text);
}
