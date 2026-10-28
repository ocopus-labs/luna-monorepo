/**
 * Products story data, shaped like `MenuItemListResponseDto`
 * (GET /business/:id/menu/items: `{ items: CatalogItem[], total, page,
 * limit, hasMore }`) with the variant stock the list joins
 * (`VariantStockDto[]`: `onHand` decimal strings in pieces). Trendz retail
 * demo: styles with size × colour variants, no recipes or food cost.
 */

export interface CatalogVariant {
  id: string;
  values: { size: string; colour: string };
  price?: number;
  mrp?: number;
  sku: string;
  barcode: string;
  isAvailable?: boolean;
}

export interface CatalogItem {
  id: string;
  name: string;
  categoryId: string;
  price: number;
  mrp: number;
  styleCode: string;
  taxCode: string;
  customTaxRate: number;
  isAvailable: boolean;
  variantAxes: Array<{ key: 'size' | 'colour'; label: string }>;
  variants: CatalogVariant[];
  updatedAt: string;
}

export interface ItemListRow {
  item: CatalogItem;
  /** Σ onHand over the variants (the stock endpoint's figure, in pieces). */
  onHand: number;
  soldOutVariants: number;
}

export const CATEGORIES = [
  { id: 'c-women', name: 'Women' },
  { id: 'c-men', name: 'Men' },
  { id: 'c-kids', name: 'Kids' },
  { id: 'c-acc', name: 'Accessories' },
];

const STYLES: Array<[string, string, number, string, string[], string[]]> = [
  [
    'Anarkali Kurta',
    'c-women',
    2499,
    'WANK21',
    ['XS', 'S', 'M', 'L', 'XL'],
    ['Teal', 'Maroon', 'Mustard', 'Ivory'],
  ],
  ['Banarasi Silk Saree', 'c-women', 4999, 'WBSS07', ['Free'], ['Red', 'Gold', 'Royal blue']],
  [
    'Slim Fit Oxford Shirt',
    'c-men',
    1799,
    'MOXF14',
    ['S', 'M', 'L', 'XL', 'XXL'],
    ['White', 'Sky', 'Pink'],
  ],
  [
    'High Rise Skinny Jeans',
    'c-women',
    2299,
    'WHRS03',
    ['26', '28', '30', '32', '34'],
    ['Indigo', 'Black'],
  ],
  ['Wool Blend Blazer', 'c-men', 5999, 'MWBB02', ['38', '40', '42', '44'], ['Charcoal', 'Navy']],
  [
    'Chiffon Dupatta',
    'c-women',
    799,
    'WCDP11',
    ['Free'],
    ['Peach', 'Mint', 'Lilac', 'Black', 'Ivory'],
  ],
  ['Nehru Jacket', 'c-men', 2599, 'MNJK05', ['S', 'M', 'L', 'XL'], ['Beige', 'Maroon', 'Black']],
  [
    'Girls Lehenga Choli',
    'c-kids',
    2199,
    'KGLC09',
    ['2-3Y', '4-5Y', '6-7Y', '8-9Y'],
    ['Pink', 'Yellow'],
  ],
  [
    'Crew Neck Tee',
    'c-men',
    699,
    'MCNT01',
    ['S', 'M', 'L', 'XL', 'XXL'],
    ['White', 'Black', 'Olive', 'Navy'],
  ],
  ['Linen Co-ord Set', 'c-women', 2999, 'WLCS06', ['S', 'M', 'L'], ['Sage', 'Sand']],
  [
    'Boys Kurta Set',
    'c-kids',
    1299,
    'KBKS04',
    ['2-3Y', '4-5Y', '6-7Y', '8-9Y', '10-11Y'],
    ['Cream', 'Blue'],
  ],
  ['Leather Belt', 'c-acc', 1299, 'ALBT02', ['32', '34', '36', '38'], ['Tan', 'Black']],
  ['Floral Maxi Dress', 'c-women', 2599, 'WFMD08', ['XS', 'S', 'M', 'L'], ['Blush', 'Navy']],
  ['Stretch Chinos', 'c-men', 1999, 'MSCH09', ['30', '32', '34', '36'], ['Khaki', 'Olive', 'Navy']],
  ['Silk Blend Stole', 'c-acc', 1199, 'ASBS04', ['Free'], ['Wine', 'Teal', 'Gold']],
  ['Kids Zip Hoodie', 'c-kids', 999, 'KKZH02', ['4-5Y', '6-7Y', '8-9Y', '10-11Y'], ['Grey', 'Red']],
  ['Rayon Palazzo', 'c-women', 899, 'WRPZ12', ['S', 'M', 'L', 'XL'], ['Black', 'White', 'Mustard']],
  ['Pique Polo', 'c-men', 1199, 'MPQP03', ['S', 'M', 'L', 'XL'], ['Navy', 'White', 'Bottle green']],
  ['Cotton Socks (3 pairs)', 'c-acc', 399, 'ACSK01', ['Free'], ['Assorted']],
  ['Sequin Party Gown', 'c-women', 6499, 'WSPG01', ['S', 'M', 'L'], ['Champagne', 'Black']],
  ['Formal Trousers', 'c-men', 2199, 'MFTR06', ['30', '32', '34', '36', '38'], ['Grey', 'Black']],
  ['Girls Party Frock', 'c-kids', 899, 'KGPF07', ['2-3Y', '4-5Y', '6-7Y'], ['Lavender', 'Peach']],
  ['Printed Scarf', 'c-acc', 699, 'APSC05', ['Free'], ['Floral', 'Paisley']],
  [
    'Straight Kurta',
    'c-women',
    1299,
    'WSTK15',
    ['S', 'M', 'L', 'XL', 'XXL'],
    ['Indigo', 'Rust', 'White'],
  ],
  ['Bomber Jacket', 'c-men', 3499, 'MBJK01', ['M', 'L', 'XL'], ['Olive', 'Black']],
];

/** Deterministic pseudo-random (a story must render the same every time). */
function rand(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function build(): ItemListRow[] {
  const r = rand(42);
  return STYLES.map(([name, categoryId, price, styleCode, sizes, colours], i) => {
    const variants: CatalogVariant[] = [];
    let onHand = 0;
    let soldOut = 0;
    sizes.forEach((size) =>
      colours.forEach((colour) => {
        const q = i === 18 ? 0 : r() < 0.18 ? 0 : Math.floor(r() * 9) + 1;
        onHand += q;
        if (q === 0) soldOut += 1;
        variants.push({
          id: `${styleCode}-${size}-${colour}`,
          values: { size, colour },
          sku: `${styleCode}-${colour.slice(0, 3).toUpperCase()}-${size}`,
          barcode: String(2000000001400 + i * 50 + variants.length),
          ...(size === 'XXL' || size === '44' ? { price: price + 200 } : {}),
        });
      }),
    );
    return {
      item: {
        id: `item-${i + 1}`,
        name,
        categoryId,
        price,
        mrp: price,
        styleCode,
        taxCode: categoryId === 'c-acc' ? '6214' : '6204',
        customTaxRate: price > 2500 ? 12 : 5,
        isAvailable: i !== 19,
        variantAxes: [
          { key: 'size', label: 'Size' },
          { key: 'colour', label: 'Colour' },
        ],
        variants,
        updatedAt: '2026-10-27T18:20:00+05:30',
      },
      onHand,
      soldOutVariants: soldOut,
    };
  });
}

export const PRODUCT_ROWS: ItemListRow[] = build();
export const PRODUCTS_TOTAL = 350;
export const VARIANTS_TOTAL = 1812;
