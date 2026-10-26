import type { CatalogItem, SchemeTargetLabel, SchemeView } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * RX-22: what a scheme targets, as the editors pick it: categories, or items
 * (a clothing style is an item, CAT-9) and their variants (SKUs). Picks are
 * `kind:id` keys so one list holds both kinds; names come from the loaded
 * catalog, else the list's `targetLabels` (the server's names for picks
 * outside the loaded page).
 */

export type PickKind = 'category' | 'item' | 'variant';

export interface PickOption {
  /** `kind:id`. */
  readonly key: string;
  readonly kind: PickKind;
  readonly id: string;
  readonly label: string;
  /** Style code, SKU or "Style"; shown under the name. */
  readonly hint?: string;
}

export const pickKey = (kind: PickKind, id: string) => `${kind}:${id}`;

export function parsePickKey(key: string): { kind: PickKind; id: string } | null {
  const at = key.indexOf(':');
  const kind = key.slice(0, at);
  if (at < 1 || !['category', 'item', 'variant'].includes(kind)) return null;
  return { kind: kind as PickKind, id: key.slice(at + 1) };
}

/** "Denim jacket · M / Indigo" (the item's axes in order). */
export function variantLabel(item: CatalogItem, values: Readonly<Record<string, string>>): string {
  const axes = item.variantAxes.length ? item.variantAxes.map((a) => a.key) : Object.keys(values);
  const parts = axes.map((k) => values[k]).filter((v): v is string => !!v);
  return parts.length ? `${item.name} · ${parts.join(' / ')}` : item.name;
}

export function categoryOptions(categories: readonly { id: string; name: string }[]): PickOption[] {
  return categories.map((c) => ({
    key: pickKey('category', c.id),
    kind: 'category',
    id: c.id,
    label: c.name,
  }));
}

/** Each item (a style when it has variants), then its variants. */
export function itemOptions(items: readonly CatalogItem[]): PickOption[] {
  const out: PickOption[] = [];
  for (const item of items) {
    const code = item.styleCode || item.sku || undefined;
    out.push({
      key: pickKey('item', item.id),
      kind: 'item',
      id: item.id,
      label: item.name,
      hint:
        item.variants.length > 0
          ? [code, m.settings_promo_pick_style({ count: String(item.variants.length) })]
              .filter(Boolean)
              .join(' · ')
          : code,
    });
    for (const v of item.variants) {
      out.push({
        key: pickKey('variant', v.id),
        kind: 'variant',
        id: v.id,
        label: variantLabel(item, v.values),
        ...(v.sku && { hint: v.sku }),
      });
    }
  }
  return out;
}

/** The server's names for a scheme's picks, as options. */
export function labelOptions(
  labels: readonly SchemeTargetLabel[] | null | undefined,
): PickOption[] {
  return (labels ?? []).map((l) => ({
    key: pickKey(l.kind, l.id),
    kind: l.kind,
    id: l.id,
    label: l.name,
    ...(l.hint && { hint: l.hint }),
  }));
}

export type TargetScope = 'all' | 'categories' | 'items';

/** A scheme's target as the editor's scope and picks. */
export function picksOf(target: SchemeView['target'] | null | undefined): {
  scope: TargetScope;
  picks: string[];
} {
  const cats = target?.categoryIds ?? [];
  const items = target?.menuItemIds ?? [];
  const variants = target?.variantIds ?? [];
  if (items.length || variants.length) {
    return {
      scope: 'items',
      picks: [
        ...items.map((id) => pickKey('item', id)),
        ...variants.map((id) => pickKey('variant', id)),
      ],
    };
  }
  if (cats.length) return { scope: 'categories', picks: cats.map((id) => pickKey('category', id)) };
  return { scope: 'all', picks: [] };
}

/** The request's target for a scope and its picks (only the scope's kinds). */
export function targetOf(scope: TargetScope, picks: readonly string[]) {
  const ids = (kind: PickKind) =>
    picks.map(parsePickKey).flatMap((p) => (p && p.kind === kind ? [p.id] : []));
  if (scope === 'categories') return { categoryIds: ids('category') };
  if (scope === 'items') {
    const menuItemIds = ids('item');
    const variantIds = ids('variant');
    return { ...(menuItemIds.length && { menuItemIds }), ...(variantIds.length && { variantIds }) };
  }
  return {};
}

/** What a scheme applies to, in words for a list row. */
export function appliesToText(p: SchemeView, names: ReadonlyMap<string, string>): string {
  const picked = picksOf(p.target);
  if (picked.scope === 'all') return m.settings_promo_scope_all();
  const fromLabels = new Map(labelOptions(p.targetLabels).map((o) => [o.key, o.label]));
  const words = picked.picks
    .map((k) => fromLabels.get(k) ?? names.get(k))
    .filter((n): n is string => !!n);
  const fallback =
    picked.scope === 'categories'
      ? m.settings_promo_scope_categories()
      : m.settings_promo_scope_items();
  if (words.length === 0) return fallback;
  const shown = words.slice(0, 3).join(', ');
  return words.length > 3
    ? m.settings_promo_more({ list: shown, count: String(words.length - 3) })
    : shown;
}
