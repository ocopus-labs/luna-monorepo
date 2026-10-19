import { describe, expect, it } from 'vitest';
import { parseStoreMenu, addLine, EMPTY_CART } from '@ocopus/client-core';
import {
  cartLineName,
  cartLineOptions,
  categoryName,
  groupName,
  itemDescription,
  itemName,
  menuIndex,
  optionName,
} from './menu-text';
import { ownerText } from './announcement';

/** i18n PR 4: menu names on the guest pages, with fallback to the stored ones. */

const menu = parseStoreMenu({
  categories: [
    {
      id: 'c1',
      name: 'Mains',
      translations: { mr: { name: 'मुख्य जेवण' } },
      items: [
        {
          id: 'i1',
          name: 'Paneer Tikka',
          description: 'Smoky',
          price: 240,
          translations: { hi: { name: 'पनीर टिक्का', description: 'धुएँदार' } },
          modifiers: {
            sizes: [{ id: 's1', name: 'Large', price: 40, translations: { mr: { name: 'मोठा' } } }],
            removals: ['onion'],
          },
          modifierGroups: [
            { id: 'g1', name: 'Bread', options: [{ id: 'o1', name: 'Naan', price: 30 }] },
          ],
        },
      ],
    },
  ],
});
const cat = menu.categories[0]!;
const item = cat.items[0]!;

describe('menu text in the guest language', () => {
  it('uses the translation, else the stored text', () => {
    expect(itemName(item, 'hi')).toBe('पनीर टिक्का');
    expect(itemName(item, 'mr')).toBe('Paneer Tikka');
    expect(itemDescription(item, 'hi')).toBe('धुएँदार');
    expect(itemDescription(item, 'en')).toBe('Smoky');
    expect(categoryName(cat, 'mr')).toBe('मुख्य जेवण');
    expect(categoryName(cat, 'hi')).toBe('Mains');
  });

  it("names the item's own blocks by the page, library groups by the owner", () => {
    const size = item.groups.find((g) => g.id === 'size')!;
    expect(groupName(size, 'en')).toBe('Size');
    expect(groupName(size, 'mr')).toBe('साईज');
    expect(
      groupName(
        item.groups.find((g) => g.id === 'g1')!,
        'hi',
      ),
    ).toBe('Bread');
    expect(optionName(size.options[0]!, 'mr')).toBe('मोठा');
  });

  it('cart lines show the guest language from the menu; the line keeps the stored names', () => {
    const cart = addLine(EMPTY_CART, {
      menuItemId: 'i1',
      name: 'Paneer Tikka',
      image: null,
      veg: true,
      basePrice: 240,
      size: { id: 's1', name: 'Large', price: 40 },
      addOns: [],
      removals: ['onion'],
      quantity: 1,
    });
    const line = cart.lines[0]!;
    const index = menuIndex(menu);
    expect(cartLineName(line, index, 'hi')).toBe('पनीर टिक्का');
    expect(cartLineOptions(line, index, 'mr')).toBe('मोठा · onion नको');
    expect(cartLineOptions(line, index, 'en')).toBe('Large · No onion');
    expect(line.name).toBe('Paneer Tikka');
    // An item no longer on the menu keeps its stored name.
    expect(cartLineName({ menuItemId: 'gone', name: 'Old dish' }, index, 'hi')).toBe('Old dish');
  });

  it("owner text: the owner's translation, else what they wrote", () => {
    expect(ownerText('Live music', { mr: 'लाइव्ह संगीत' }, 'mr')).toBe('लाइव्ह संगीत');
    expect(ownerText('Live music', { mr: 'लाइव्ह संगीत' }, 'hi')).toBe('Live music');
    expect(ownerText('Live music', undefined, 'en')).toBe('Live music');
  });
});
