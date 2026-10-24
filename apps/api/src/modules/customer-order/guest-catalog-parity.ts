import {
  lineTaxInfo,
  type SubmittedLine,
  type TaxContext,
} from '@ocopus/domain';
import {
  assembleMenu,
  canonicalMenu,
  cartsFor,
  diffValues,
  explodeMenu,
  menuResponseOf,
  readCatalogItems,
  readGuestMenu,
  readPricingMenu,
  stableStringify,
  PRICING_COMBO_DEPTH,
  type RawDb,
  type ValueDiff,
} from 'src/modules/catalog';
import type { MenuResponse } from 'src/modules/menu';
import {
  resolveCartItems,
  type CartLineInput,
  type CustomerMenuJson,
} from './customer-cart-pricing';
import { publicMenuCategories, qrMenuCategories } from './public-menu';

/**
 * CAT-5 parity (foundations plan §3.8): what guests and the CAT-5 lookups
 * read from the catalog rows equals what they read from the JSON compat
 * copy, per business:
 *
 * - the online / browse menu, the QR table menu and every dish page,
 *   through the guest projection, under the CAT-2 rule (every value exact,
 *   entity arrays matched by id); array order differences are reported as
 *   `orderDrift` (guest pages show the order they get);
 * - guest cart pricing (`resolveCartItems`, what the quote and checkout
 *   charge) over the cart's pricing menu from rows vs the whole copy, for
 *   carts covering every item, option and attached group;
 * - the item lookups (search, review names, ticket translations, the
 *   featured-dish check): live items' id, name, category and translations.
 *
 * `guestCorpusParity` prices the FND-0a cart corpus with the guest resolver
 * over each corpus menu and over that menu exploded and assembled again.
 */

type Loose = Record<string, unknown>;

export interface GuestParity {
  businessId: string;
  ok: boolean;
  online: ValueDiff[];
  qr: ValueDiff[];
  dishes: { checked: number; mismatched: string[] };
  carts: { checked: number; mismatches: GuestCartMismatch[] };
  lookups: ValueDiff[];
  /**
   * Informational, as the CAT-2 normaliser's raw order drift: projections
   * equal as sets (entities matched by id) but in another array order.
   * Rows order options by `sortOrder` then id, so a copy never rewritten
   * since CAT-3 whose options carry no `sortOrder` lists them differently;
   * the next catalog write rewrites the copy in the rows' order.
   */
  orderDrift: { online: boolean; qr: boolean; dishes: number };
}

export interface GuestCartMismatch {
  lines: SubmittedLine[];
  left: string;
  right: string;
}

/** A JSON round trip: what the wire carries (undefined keys dropped). */
const wire = (v: unknown): unknown =>
  v === undefined ? undefined : JSON.parse(JSON.stringify(v));

/** The submitted lines as a guest cart (a name, a client price). */
function cartOf(lines: readonly SubmittedLine[]): CartLineInput[] {
  return lines.map((l) => ({
    menuItemId: l.menuItemId,
    name: l.name ?? l.menuItemId,
    quantity: l.quantity,
    basePrice: Number(l.basePrice ?? 0),
    ...(l.modifiers && {
      modifiers: l.modifiers,
    }),
  }));
}

/** The tax contexts each priced line's rate is checked under. */
const TAX_CASES = [
  {
    context: { mode: 'regime', regime: 'gst_india', regionCode: '27' },
    defaults: { regimeDefaultRate: 5, flatRate: 0 },
  },
  {
    context: { mode: 'flat' },
    defaults: { regimeDefaultRate: 5, flatRate: 5 },
  },
] as const;

/**
 * One guest cart's outcome, comparable across menus (no random line ids):
 * the priced lines, each line's tax rate and code as `applyCartTax` takes
 * them (`lineTaxInfo` over the line's menu item), and the combo parts the
 * stock walk would follow; or the refusal.
 */
export function guestCartOutcome(
  menu: CustomerMenuJson | null,
  lines: readonly SubmittedLine[],
): string {
  try {
    const { orderItems, menuItemMap } = resolveCartItems(menu, cartOf(lines));
    return stableStringify(
      wire(
        orderItems.map((it) => {
          const { id: _id, ...rest } = it as unknown as Loose;
          void _id;
          const item = menuItemMap.get(it.menuItemId);
          return {
            ...rest,
            basePrice: Number(rest.basePrice),
            tax: TAX_CASES.map((t) =>
              lineTaxInfo(t.context as TaxContext, item, t.defaults),
            ),
            parts: (item?.comboComponents ?? []).map((c) => ({
              id: c.menuItemId,
              quantity: Number(c.quantity ?? 1),
              found: menuItemMap.has(c.menuItemId),
            })),
          };
        }),
      ),
    );
  } catch (e) {
    const http = e as { getResponse?: () => unknown };
    return stableStringify(
      http.getResponse ? { error: http.getResponse() } : { thrown: String(e) },
    );
  }
}

/** Guest carts priced over two menus. */
export function compareGuestCarts(
  left: CustomerMenuJson | null,
  right: (lines: readonly SubmittedLine[]) => CustomerMenuJson | null,
  carts: readonly SubmittedLine[][],
): { checked: number; mismatches: GuestCartMismatch[] } {
  const mismatches: GuestCartMismatch[] = [];
  for (const lines of carts) {
    const l = guestCartOutcome(left, lines);
    const r = guestCartOutcome(right(lines), lines);
    if (l !== r) mismatches.push({ lines: [...lines], left: l, right: r });
  }
  return { checked: carts.length, mismatches };
}

/** What the lookups read of a menu: live items' id, name, category, names. */
function lookupView(menu: Pick<MenuResponse, 'items' | 'categories'>) {
  const cats = new Map(
    (menu.categories ?? []).map((c) => [c.id, c.name] as const),
  );
  return canonicalMenu({
    items: (menu.items ?? []).map((i) => ({
      id: i.id,
      name: i.name,
      categoryId: i.categoryId,
      categoryName: i.categoryId ? cats.get(i.categoryId) : undefined,
      translations: (i as { translations?: unknown }).translations,
    })),
  });
}

/** CAT-5 parity for one business (read-only; run inside one snapshot). */
export async function guestParityOne(
  db: RawDb,
  businessId: string,
): Promise<GuestParity> {
  const json = (await readGuestMenu(db, businessId, { source: 'json' })).menu;
  const rows = (await readGuestMenu(db, businessId, { source: 'rows' })).menu;

  const exact = (a: unknown, b: unknown) =>
    stableStringify(wire(a)) === stableStringify(wire(b));
  const onlineL = publicMenuCategories(json);
  const onlineR = publicMenuCategories(rows);
  const online = diffValues(wire(onlineL), wire(onlineR));
  const qrL = qrMenuCategories(json);
  const qrR = qrMenuCategories(rows);
  const qr = diffValues(wire(qrL), wire(qrR));
  const orderDrift = {
    online: online.length === 0 && !exact(onlineL, onlineR),
    qr: qr.length === 0 && !exact(qrL, qrR),
    dishes: 0,
  };

  const dishes = { checked: 0, mismatched: [] as string[] };
  for (const item of json.items ?? []) {
    if (typeof item?.id !== 'string') continue;
    dishes.checked++;
    const one = (
      await readGuestMenu(db, businessId, { itemId: item.id, source: 'rows' })
    ).menu;
    const l = publicMenuCategories(json, { onlyItemId: item.id });
    const r = publicMenuCategories(one, { onlyItemId: item.id });
    if (diffValues(wire(l), wire(r)).length) dishes.mismatched.push(item.id);
    else if (!exact(l, r)) orderDrift.dishes++;
  }

  // Guest carts: the old read (the whole copy) vs the cart's pricing menu.
  const full = (await readPricingMenu(db, businessId, [], PRICING_COMBO_DEPTH, {
    source: 'json',
  })) as unknown as CustomerMenuJson;
  const carts = cartsFor(full);
  const subsets = new Map<string, CustomerMenuJson>();
  for (const lines of carts) {
    const key = lines.map((l) => l.menuItemId).join('\u0000');
    if (!subsets.has(key)) {
      subsets.set(
        key,
        await readPricingMenu(
          db,
          businessId,
          lines.map((l) => l.menuItemId),
        ),
      );
    }
  }
  const cartParity = compareGuestCarts(
    full,
    (lines) =>
      subsets.get(lines.map((l) => l.menuItemId).join('\u0000')) ?? null,
    carts,
  );

  const lookups = diffValues(
    lookupView(
      await readCatalogItems(db, businessId, {
        categories: true,
        source: 'json',
      }),
    ),
    lookupView(
      await readCatalogItems(db, businessId, {
        categories: true,
        source: 'rows',
      }),
    ),
  );

  return {
    businessId,
    ok:
      online.length === 0 &&
      qr.length === 0 &&
      dishes.mismatched.length === 0 &&
      cartParity.mismatches.length === 0 &&
      lookups.length === 0,
    online,
    qr,
    dishes,
    carts: cartParity,
    lookups,
    orderDrift,
  };
}

/**
 * The FND-0a corpus through the guest resolver: each case (and the
 * generated carts of its menu) over the corpus menu vs the menu exploded
 * and assembled again, plus each corpus menu's guest projections.
 */
export function guestCorpusParity(corpus: {
  menus: Record<string, unknown>;
  cases: Array<{ id: string; menu: string; lines: SubmittedLine[] }>;
}): { cases: number; checks: number; mismatches: number; details: string[] } {
  const details: string[] = [];
  let checks = 0;
  let mismatches = 0;
  const assembled = new Map<string, MenuResponse>();
  for (const [name, menu] of Object.entries(corpus.menus)) {
    const ex = explodeMenu(menu, {
      businessId: 'corpus',
      catalogId: 'corpus',
      head: { revision: 0, menuVersion: 1 },
      now: '2026-01-01T00:00:00.000Z',
    });
    const rows = assembleMenu(ex.rows);
    assembled.set(name, rows);
    const copy = menuResponseOf(menu, { revision: 0, menuVersion: 1 });
    for (const [label, project] of [
      ['online', publicMenuCategories],
      ['qr', qrMenuCategories],
    ] as const) {
      checks++;
      const d = diffValues(wire(project(copy)), wire(project(rows)));
      if (d.length) {
        mismatches++;
        details.push(`${name} ${label}: ${d[0].path}`);
      }
    }
  }
  for (const c of corpus.cases) {
    const left = corpus.menus[c.menu] as CustomerMenuJson;
    const right = assembled.get(c.menu) as unknown as CustomerMenuJson;
    const r = compareGuestCarts(left, () => right, [
      c.lines,
      ...cartsFor(left),
    ]);
    checks += r.checked;
    mismatches += r.mismatches.length;
    if (r.mismatches.length)
      details.push(`${c.id}: ${r.mismatches.length} guest cart mismatch(es)`);
  }
  return { cases: corpus.cases.length, checks, mismatches, details };
}
