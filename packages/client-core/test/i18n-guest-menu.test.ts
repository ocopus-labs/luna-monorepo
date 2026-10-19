import { describe, expect, it } from 'vitest';
import { parseStoreMenu, parseTrackedOrder, parseGuestPrivacy } from '../src/storefront/model';
import { parsePublicStorefront } from '../src/storefront/guest-page';
import { toOrderItems, addLine, EMPTY_CART } from '../src/storefront/cart';
import { parseCatalogItem, parseModifierGroup } from '../src/catalog/model';
import {
  categoryBody,
  categoryDraft,
  createItemBody,
  itemDraft,
  modifierGroupBody,
  modifierGroupDraft,
  updateItemPatch,
} from '../src/catalog/requests';
import { parseMenuCsv } from '../src/onboarding/csv';
import { parsePosMenu, searchPosItems } from '../src/pos/model';
import { parseOrder } from '../src/orders/model';

/** i18n PR 4: the multilingual menu and guest languages, client side. */

const menuRaw = {
  categories: [
    {
      id: 'c1',
      name: 'Mains',
      translations: { hi: { name: 'मुख्य व्यंजन', description: 'गरम' }, fr: { name: 'x' } },
      items: [
        {
          id: 'i1',
          name: 'Paneer Tikka',
          description: 'Smoky',
          price: 240,
          translations: { mr: { name: 'पनीर टिक्का' } },
          modifiers: { sizes: [{ id: 's1', name: 'Large', price: 40, translations: { hi: { name: 'बड़ा' } } }] },
          modifierGroups: [
            {
              id: 'g1',
              name: 'Bread',
              translations: { mr: { name: 'पोळी' } },
              options: [{ id: 'o1', name: 'Naan', price: 30, translations: { mr: { name: 'नान' } } }],
            },
          ],
        },
      ],
    },
  ],
};

describe('guest menu: translations are parsed, never priced', () => {
  it('keeps item, category, group and option translations; drops unknown languages', () => {
    const menu = parseStoreMenu(menuRaw);
    const cat = menu.categories[0]!;
    expect(cat.translations).toEqual({ hi: { name: 'मुख्य व्यंजन', description: 'गरम' } });
    const item = cat.items[0]!;
    expect(item.translations).toEqual({ mr: { name: 'पनीर टिक्का' } });
    expect(item.price).toBe(240);
    const size = item.groups.find((g) => g.id === 'size')!;
    expect(size.options[0]!.translations).toEqual({ hi: { name: 'बड़ा' } });
    const bread = item.groups.find((g) => g.id === 'g1')!;
    expect(bread.translations).toEqual({ mr: { name: 'पोळी' } });
    expect(bread.options[0]!.translations).toEqual({ mr: { name: 'नान' } });
  });

  it('the order request carries ids and stored names only', () => {
    const cart = addLine(EMPTY_CART, {
      menuItemId: 'i1',
      name: 'Paneer Tikka',
      image: null,
      veg: true,
      basePrice: 240,
      size: { id: 's1', name: 'Large', price: 40 },
      addOns: [],
      removals: [],
      quantity: 1,
    });
    const [line] = toOrderItems(cart);
    expect(JSON.stringify(line)).not.toContain('translations');
    expect(line).toMatchObject({ name: 'Paneer Tikka', basePrice: 240 });
  });

  it('tracker lines keep the names the order was placed with; the courier name may be blank', () => {
    const t = parseTrackedOrder({
      order: {
        items: [{ name: 'Dal', quantity: 1, totalPrice: 90, translations: { hi: { name: 'दाल' } } }],
        courier: { phone: null },
      },
      storefront: { languages: { offered: ['en', 'hi'], default: 'hi' } },
    });
    expect(t.lines[0]!.translations).toEqual({ hi: { name: 'दाल' } });
    expect(t.courier?.name).toBe('');
    expect(t.storefront.languages).toEqual({ offered: ['en', 'hi'], default: 'hi' });
  });
});

describe('guest page slice: languages and owner text', () => {
  it('reads the offered languages (English only when absent) and the owner text in hi/mr', () => {
    const plain = parsePublicStorefront({}, 'luna');
    expect(plain.languages).toEqual({ offered: ['en'], default: 'en' });
    const sf = parsePublicStorefront(
      {
        announcement: { id: 'a', text: 'Live music', link: null, translations: { mr: 'लाइव्ह संगीत', xx: 'no' } },
        about: 'Family kitchen',
        aboutTranslations: { hi: 'पारिवारिक रसोई' },
        featured: { title: 'Picks', itemIds: ['i1'], titleTranslations: { hi: 'ख़ास' } },
        languages: { offered: ['mr', 'en'], default: 'mr' },
      },
      'luna',
    );
    expect(sf.languages).toEqual({ offered: ['en', 'mr'], default: 'mr' });
    expect(sf.announcement?.translations).toEqual({ mr: 'लाइव्ह संगीत' });
    expect(sf.aboutTranslations).toEqual({ hi: 'पारिवारिक रसोई' });
    expect(sf.featured?.titleTranslations).toEqual({ hi: 'ख़ास' });
    expect(parseGuestPrivacy({ storefront: { languages: { offered: ['hi'], default: 'hi' } } }).storefront.languages).toEqual({
      offered: ['hi'],
      default: 'hi',
    });
  });
});

describe('catalog editor: names in other languages', () => {
  const item = parseCatalogItem({
    id: 'i1',
    name: 'Paneer Tikka',
    price: 240,
    categoryId: 'c1',
    translations: { hi: { name: 'पनीर टिक्का', description: 'धुएँदार' } },
    modifiers: { sizes: [{ id: 's1', name: 'Large', price: 40, sortOrder: 0, translations: { mr: { name: 'मोठा' } } }] },
  });

  it('round-trips through the draft; an untouched draft sends no translations change', () => {
    const draft = itemDraft(item);
    expect(draft.translations).toEqual({
      hi: { name: 'पनीर टिक्का', description: 'धुएँदार' },
      mr: { name: '', description: '' },
    });
    expect(updateItemPatch(draft, structuredClone(draft))).toEqual({});
    expect(createItemBody(draft).translations).toEqual({ hi: { name: 'पनीर टिक्का', description: 'धुएँदार' } });
    expect(createItemBody(draft).modifiers?.sizes?.[0]).toMatchObject({ price: 40, translations: { mr: { name: 'मोठा' } } });
  });

  it('an edit sends only the changed translations, and null when every one is cleared', () => {
    const before = itemDraft(item);
    const after = structuredClone(before);
    after.translations!.mr = { name: ' पनीर टिक्का ', description: '' };
    const patch = updateItemPatch(before, after);
    expect(Object.keys(patch)).toEqual(['translations']);
    expect(patch.translations).toEqual({
      hi: { name: 'पनीर टिक्का', description: 'धुएँदार' },
      mr: { name: 'पनीर टिक्का' },
    });
    const cleared = structuredClone(before);
    cleared.translations = { hi: { name: '', description: '' }, mr: { name: '', description: '' } };
    expect(updateItemPatch(before, cleared)).toEqual({ translations: null });
  });

  it('categories and modifier groups carry their names too', () => {
    const cat = categoryDraft({
      id: 'c1',
      name: 'Mains',
      description: null,
      image: null,
      sortOrder: 0,
      isActive: true,
      requiresKitchen: true,
      itemCount: null,
      translations: { mr: { name: 'मुख्य' } },
    });
    expect(categoryBody(cat).translations).toEqual({ mr: { name: 'मुख्य' } });
    const group = parseModifierGroup({
      id: 'g1',
      name: 'Bread',
      translations: { hi: { name: 'रोटी' } },
      options: [{ id: 'o1', name: 'Naan', price: 30, translations: { hi: { name: 'नान' } } }],
    });
    const body = modifierGroupBody(modifierGroupDraft(group));
    expect(body.translations).toEqual({ hi: { name: 'रोटी' } });
    expect(body.options[0]).toMatchObject({ price: 30, translations: { hi: { name: 'नान' } } });
    const bare = modifierGroupBody(modifierGroupDraft(null));
    expect(bare.translations).toBeNull();
  });
});

describe('menu CSV: name_hi / name_mr columns', () => {
  it('reads them by header, NFC, only with a name', () => {
    const csv = [
      'name,price,category,description,name_hi,name_mr,description_mr',
      `Dal,90,Mains,,दाल,${'डाळ'.normalize('NFD')},घरगुती`,
      'Rice,60,Mains,,,,orphan',
    ].join('\n');
    const { rows } = parseMenuCsv(csv);
    expect(rows[0]!.translations).toEqual({
      hi: { name: 'दाल' },
      mr: { name: 'डाळ'.normalize('NFC'), description: 'घरगुती' },
    });
    expect(rows[1]!.translations).toBeUndefined();
    expect(rows[0]!.errors).toEqual([]);
  });

  it('a sheet without a header has no translation columns', () => {
    expect(parseMenuCsv('Dal,90,Mains,,दाल').rows[0]!.translations).toBeUndefined();
  });
});

describe('POS search and the KDS line names', () => {
  const pos = parsePosMenu(
    {
      categories: [{ id: 'c1', name: 'Mains', isActive: true, sortOrder: 0 }],
      items: [
        { id: 'i1', name: 'Paneer Tikka', price: 240, categoryId: 'c1', translations: { mr: { name: 'पनीर टिक्का' } } },
        { id: 'i2', name: 'Dal Fry', price: 90, categoryId: 'c1' },
      ],
      modifierGroups: [],
    },
    'INR',
  );

  it('matches the English name or any translation, NFC', () => {
    expect(searchPosItems(pos, 'paneer').map((i) => i.id)).toEqual(['i1']);
    expect(searchPosItems(pos, 'टिक्का').map((i) => i.id)).toEqual(['i1']);
    expect(searchPosItems(pos, 'पनीर टिक्का'.normalize('NFD')).map((i) => i.id)).toEqual(['i1']);
    expect(searchPosItems(pos, 'dal fry').map((i) => i.id)).toEqual(['i2']);
    expect(pos.items.find((i) => i.id === 'i1')!.translations).toEqual({ mr: { name: 'पनीर टिक्का' } });
  });

  it('order lines keep the names a line was sold with', () => {
    const order = parseOrder({
      order: {
        id: 'o1',
        orderNumber: 'ORD-1',
        status: 'active',
        items: [{ id: 'l1', name: 'Paneer Tikka', quantity: 1, totalPrice: 240, translations: { mr: { name: 'पनीर टिक्का' } } }],
        pricing: {},
      },
    } as never);
    expect(order.lines[0]!.translations).toEqual({ mr: { name: 'पनीर टिक्का' } });
  });
});
