/**
 * Product detail story data, shaped like `MenuItemResponseDto`
 * (GET /business/:id/menu/items/:itemId → `{ item: CatalogItem }`) and
 * `VariantStockResponseDto` (GET …/items/:itemId/variants/stock: one
 * `onHand` decimal string per variant, pieces), plus the HQ stock-by-outlet
 * figures (`HqStockVariantDto`-like) for the multi-outlet view.
 */
import type { CatalogItem, CatalogVariant } from './products-data';

const SIZES = ['XS', 'S', 'M', 'L', 'XL'];
const COLOURS = ['Teal', 'Maroon', 'Mustard', 'Ivory'];

/** Stock in this store, size × colour (pieces). */
const ON_HAND: Record<string, number[]> = {
  XS: [1, 0, 2, 1],
  S: [3, 3, 0, 4],
  M: [5, 4, 3, 6],
  L: [3, 5, 2, 4],
  XL: [0, 3, 1, 2],
};
/** Across the 9 outlets. */
const CHAIN: Record<string, number[]> = {
  XS: [9, 6, 11, 7],
  S: [24, 19, 8, 21],
  M: [31, 28, 17, 26],
  L: [22, 25, 12, 18],
  XL: [8, 14, 6, 9],
};

const variants: CatalogVariant[] = [];
SIZES.forEach((size, si) =>
  COLOURS.forEach((colour, ci) => {
    variants.push({
      id: `v-${size}-${colour}`,
      values: { size, colour },
      sku: `WANK21-${colour.slice(0, 3).toUpperCase()}-${size}`,
      barcode: String(2000000001456 + si * 7 + ci * 31),
      ...(size === 'XL' ? { price: 2699, mrp: 2699 } : {}),
      ...(colour === 'Mustard' && size === 'XS' ? { isAvailable: false } : {}),
    });
  }),
);

export const PRODUCT: CatalogItem & { description: string; category: string } = {
  id: 'item-1',
  name: 'Anarkali Kurta',
  category: 'Women',
  categoryId: 'c-women',
  price: 2499,
  mrp: 2499,
  styleCode: 'WANK21',
  taxCode: '6204',
  customTaxRate: 5,
  isAvailable: true,
  variantAxes: [
    { key: 'size', label: 'Size' },
    { key: 'colour', label: 'Colour' },
  ],
  variants,
  updatedAt: '2026-10-27T18:20:00+05:30',
  description: 'Rayon Anarkali with gota-patti yoke and flared hem. Hand wash cold.',
};

export interface VariantStock {
  variantId: string;
  onHand: string;
  unit: 'piece';
}

export const STOCK: VariantStock[] = variants.map((v) => {
  const row = ON_HAND[v.values.size];
  return { variantId: v.id, onHand: String(row[COLOURS.indexOf(v.values.colour)]), unit: 'piece' };
});

export const CHAIN_STOCK: VariantStock[] = variants.map((v) => {
  const row = CHAIN[v.values.size];
  return { variantId: v.id, onHand: String(row[COLOURS.indexOf(v.values.colour)]), unit: 'piece' };
});

/** The selected variant's stock at the other outlets. */
export const ELSEWHERE = [
  { name: 'DC Bhiwandi', onHand: 12 },
  { name: 'Bandra', onHand: 4 },
  { name: 'Thane', onHand: 3 },
  { name: 'Pune Phoenix', onHand: 2 },
  { name: 'Ahmedabad', onHand: 1 },
];

export const SALES_30D = { pieces: 37, amount: 92463 };
export const AXES = { sizes: SIZES, colours: COLOURS };
