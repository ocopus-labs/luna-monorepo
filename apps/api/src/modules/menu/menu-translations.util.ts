import {
  normaliseMenuTranslations,
  normaliseNameTranslations,
} from '@ocopus/domain';
import type { MenuItemModifier, MenuItemModifiers } from './interfaces';

/**
 * The multilingual menu on the write path (i18n PR 4, plan §5). Only what
 * the domain's normalisers return is stored: Hindi / Marathi names (and
 * descriptions on items and categories), cleaned and capped. Nothing here is
 * read by pricing, tax or the modifier rules.
 */

/**
 * Apply a request's `translations` to a menu entity: absent = unchanged,
 * `null` or nothing left after normalising = removed, else replaced.
 */
export function applyTranslations(
  target: { translations?: unknown },
  incoming: unknown,
  opts: { description?: boolean } = {},
): void {
  if (incoming === undefined) return;
  const next = opts.description
    ? normaliseMenuTranslations(incoming, { description: true })
    : normaliseNameTranslations(incoming);
  if (next) target.translations = next;
  else delete target.translations;
}

/** An item's own options with their `translations` normalised (or dropped). */
export function withOptionTranslations(
  modifiers: MenuItemModifiers | undefined,
): MenuItemModifiers | undefined {
  if (!modifiers) return modifiers;
  const pass = (list: MenuItemModifier[] | undefined) =>
    list?.map((option) => {
      const { translations, ...rest } = option as MenuItemModifier & {
        translations?: unknown;
      };
      const t = normaliseNameTranslations(translations);
      return t ? { ...rest, translations: t } : rest;
    });
  return {
    ...modifiers,
    ...(modifiers.sizes && { sizes: pass(modifiers.sizes) }),
    ...(modifiers.spiceLevels && { spiceLevels: pass(modifiers.spiceLevels) }),
    ...(modifiers.addOns && { addOns: pass(modifiers.addOns) }),
  };
}
