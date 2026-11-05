import type {
  GstIndiaRate,
  StarterAxis,
  StarterCategory,
  StarterItem,
  StarterNames,
  StarterNote,
  StarterPack,
  StarterPackId,
  StarterSoldBy,
  StarterUnit,
  StarterValueRule,
} from './types';

/** `[key, English, Hindi, Marathi]`. */
export type CategoryRow = readonly [key: string, name: string, hi: string, mr: string];

export interface RowExtra {
  readonly valueRule?: StarterValueRule;
  readonly note?: StarterNote;
  readonly axes?: readonly StarterAxis[];
  readonly soldBy?: StarterSoldBy;
}

/** `[slug, category, English, Hindi, Marathi, HSN, GST %, unit, source, extra?]`. */
export type ItemRow = readonly [
  slug: string,
  category: string,
  name: string,
  hi: string,
  mr: string,
  hsn: string,
  gst: GstIndiaRate,
  unit: StarterUnit,
  source: string,
  extra?: RowExtra,
];

const SOLD_BY_UNIT: Partial<Record<StarterUnit, StarterSoldBy>> = {
  kg: 'weight',
  l: 'volume',
};

function item(pack: StarterPackId, row: ItemRow): StarterItem {
  const [slug, category, name, hi, mr, hsn, gst, unit, source, extra = {}] = row;
  return {
    id: `${pack}.${slug}`,
    category,
    name,
    hi,
    mr,
    hsn,
    gst,
    unit,
    soldBy: extra.soldBy ?? SOLD_BY_UNIT[unit] ?? 'unit',
    source,
    ...(extra.valueRule && { valueRule: extra.valueRule }),
    ...(extra.note && { note: extra.note }),
    ...(extra.axes && { axes: extra.axes }),
  };
}

/** A pack from compact rows (the data files stay one line per item). */
export function pack(
  id: StarterPackId,
  names: StarterNames,
  categories: readonly CategoryRow[],
  rows: readonly ItemRow[],
): StarterPack {
  return {
    id,
    ...names,
    categories: categories.map(
      ([key, name, hi, mr]): StarterCategory => ({ key, name, hi, mr }),
    ),
    items: rows.map((r) => item(id, r)),
  };
}
