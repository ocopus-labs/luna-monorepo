import { formatMoney, fromMinorUnits } from '@ocopus/client-core';

/**
 * Demo bill maths (marketing-brief §3.5 D1). Integer paise end to end, never
 * floats. Restaurant service in India is 5 % GST; intra-state it splits into
 * CGST 2.5 % + SGST 2.5 %, worked out per line and rounded to the paisa per
 * half, so the two halves are always equal (the POS rule the app shows).
 * Prices are examples, labelled as such wherever they render.
 */

export interface MenuItem {
  readonly id: string;
  readonly name: string;
  /** Example price, in paise. */
  readonly paise: number;
  readonly category: 'South Indian' | 'Tandoor' | 'Meals' | 'Drinks';
  /** Optional choices (one at most), each adding to the price. */
  readonly options?: readonly { readonly id: string; readonly name: string; readonly paise: number }[];
  /** A two-letter mark for the tile. */
  readonly mark: string;
}

export const MENU: readonly MenuItem[] = [
  {
    id: 'masala-dosa',
    name: 'Masala dosa',
    paise: 12000,
    category: 'South Indian',
    mark: 'MD',
    options: [
      { id: 'plain', name: 'As it comes', paise: 0 },
      { id: 'ghee', name: 'Ghee roast', paise: 3000 },
      { id: 'sambar', name: 'Extra sambar', paise: 2000 },
    ],
  },
  { id: 'paneer-tikka', name: 'Paneer tikka', paise: 26000, category: 'Tandoor', mark: 'PT' },
  { id: 'veg-thali', name: 'Veg thali', paise: 22000, category: 'Meals', mark: 'VT' },
  { id: 'filter-coffee', name: 'Filter coffee', paise: 6000, category: 'Drinks', mark: 'FC' },
  { id: 'masala-chai', name: 'Masala chai', paise: 4000, category: 'Drinks', mark: 'MC' },
  { id: 'lime-soda', name: 'Lime soda', paise: 7000, category: 'Drinks', mark: 'LS' },
];

export const GST_RATE_BP = 500; // 5 %, in basis points
export const HALF_RATE_BP = GST_RATE_BP / 2; // 2.5 % each for CGST and SGST

export interface BillLine {
  readonly key: string;
  readonly itemId: string;
  readonly name: string;
  readonly qty: number;
  /** Unit price including the chosen option, in paise. */
  readonly unitPaise: number;
  readonly option?: string;
}

export interface BillTotals {
  readonly subtotal: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly total: number;
}

/** Round half up to the paisa: `amount × bp / 10000`. */
export const taxOf = (amountPaise: number, bp: number): number => Math.round((amountPaise * bp) / 10_000);

export function totals(lines: readonly BillLine[]): BillTotals {
  let subtotal = 0;
  let half = 0;
  for (const l of lines) {
    const amount = l.unitPaise * l.qty;
    subtotal += amount;
    half += taxOf(amount, HALF_RATE_BP);
  }
  return { subtotal, cgst: half, sgst: half, total: subtotal + 2 * half };
}

/** "₹120.00" from paise, through client-core's formatter (en-IN). */
export const money = (paise: number): string => formatMoney(fromMinorUnits(BigInt(paise), 'INR'), 'INR');

/** Add one of an item (with an option) to the bill, merging identical lines. */
export function addLine(lines: readonly BillLine[], item: MenuItem, optionId?: string): BillLine[] {
  const option = item.options?.find((o) => o.id === optionId && o.paise >= 0);
  const key = option && option.paise > 0 ? `${item.id}:${option.id}` : item.id;
  const existing = lines.find((l) => l.key === key);
  if (existing) return lines.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l));
  return [
    ...lines,
    {
      key,
      itemId: item.id,
      name: item.name,
      qty: 1,
      unitPaise: item.paise + (option?.paise ?? 0),
      ...(option && option.paise > 0 ? { option: option.name } : {}),
    },
  ];
}

export function removeOne(lines: readonly BillLine[], key: string): BillLine[] {
  return lines.flatMap((l) => (l.key !== key ? [l] : l.qty > 1 ? [{ ...l, qty: l.qty - 1 }] : []));
}
