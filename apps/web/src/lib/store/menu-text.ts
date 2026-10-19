import { localizedMenuDescription, localizedMenuName } from '@ocopus/domain/browser';
import type {
  MenuItem,
  MenuOptionChoice,
  MenuOptionGroup,
  StoreCartLine,
  StoreMenu,
  StoreMenuCategory,
} from '@ocopus/client-core';
import type { LunaLocale } from '@ocopus/i18n';
import { m } from '@ocopus/i18n/messages';

/**
 * The multilingual menu on the guest pages (i18n PR 4): every dish,
 * category, group and option name in the guest's language, falling back to
 * the stored (English) one. Each helper takes the locale explicitly: call it
 * in markup or a `$derived` with `i18n.locale`, so a language switch
 * re-renders. Display only: the cart, quote and order carry ids and the
 * stored names, never these.
 */

export function itemName(
  item: Pick<MenuItem, 'name' | 'translations'>,
  locale: LunaLocale,
): string {
  return localizedMenuName(item, locale);
}

export function itemDescription(
  item: Pick<MenuItem, 'description' | 'translations'>,
  locale: LunaLocale,
): string {
  return localizedMenuDescription(item, locale);
}

export function categoryName(category: StoreMenuCategory, locale: LunaLocale): string {
  return localizedMenuName(category, locale) || m.store_menu_fallback({}, { locale });
}

export function categoryDescription(category: StoreMenuCategory, locale: LunaLocale): string {
  return localizedMenuDescription(category, locale);
}

/** The item's own blocks are named by the page; a library group by the owner. */
export function groupName(group: MenuOptionGroup, locale: LunaLocale): string {
  switch (group.id) {
    case 'size':
      return m.store_option_size({}, { locale });
    case 'spice':
      return m.store_option_spice({}, { locale });
    case 'addons':
      return m.store_option_addons({}, { locale });
    default:
      return localizedMenuName(group, locale) || m.store_option_more({}, { locale });
  }
}

export function optionName(
  option: Pick<MenuOptionChoice, 'name' | 'translations'>,
  locale: LunaLocale,
): string {
  return localizedMenuName(option, locale);
}

/** Item and option lookups for the cart, which keeps ids and stored names. */
export interface MenuIndex {
  readonly items: ReadonlyMap<string, MenuItem>;
  readonly options: ReadonlyMap<string, MenuOptionChoice>;
}

export const EMPTY_MENU_INDEX: MenuIndex = { items: new Map(), options: new Map() };

export function menuIndex(menu: StoreMenu | null | undefined): MenuIndex {
  if (!menu) return EMPTY_MENU_INDEX;
  const items = new Map<string, MenuItem>();
  const options = new Map<string, MenuOptionChoice>();
  for (const c of menu.categories) {
    for (const item of c.items) {
      items.set(item.id, item);
      for (const g of item.groups)
        for (const o of g.options) if (!options.has(o.id)) options.set(o.id, o);
    }
  }
  return { items, options };
}

/** A cart line's dish name in `locale` (its stored name when the menu has no translation). */
export function cartLineName(
  line: Pick<StoreCartLine, 'menuItemId' | 'name'>,
  index: MenuIndex,
  locale: LunaLocale,
): string {
  const item = index.items.get(line.menuItemId);
  return localizedMenuName({ name: line.name, translations: item?.translations }, locale);
}

/** "Large · Cheese · No onion" in `locale` (the removal word itself is the owner's). */
export function cartLineOptions(line: StoreCartLine, index: MenuIndex, locale: LunaLocale): string {
  const choice = (c: { id: string; name: string } | undefined) =>
    c
      ? localizedMenuName(
          { name: c.name, translations: index.options.get(c.id)?.translations },
          locale,
        )
      : null;
  return [
    choice(line.size),
    choice(line.spiceLevel),
    ...line.addOns.map((a) => choice(a)),
    ...line.removals.map((r) => m.store_line_without({ item: r }, { locale })),
  ]
    .filter(Boolean)
    .join(' · ');
}
