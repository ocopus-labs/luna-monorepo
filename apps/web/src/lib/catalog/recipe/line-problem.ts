import { lineProblem, type RecipeLineDraft } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * client-core's `lineProblem` in the UI language (i18n PR 5). client-core
 * returns English sentences; each known one maps to a message, anything else
 * shows as it is. Call it when the error is made (validate) or in markup.
 */
const PROBLEMS: Readonly<Record<string, () => string>> = {
  'Pick an ingredient': m.catalog_rec_pick_ingredient,
  'Enter a quantity above 0': m.catalog_rec_qty_above_zero,
  'Up to 3 decimals': m.catalog_rec_three_decimals,
};

export function lineProblemText(l: RecipeLineDraft): string | null {
  const p = lineProblem(l);
  if (p === null) return null;
  return PROBLEMS[p]?.() ?? p;
}
