import type { PosItem, PosModifierGroup, PosOption } from './model';

/**
 * What the cashier picked for one line (PRD 03 §5.3): option **ids** only,
 * copied from the menu, never names or prices. Item-level sizes, spice
 * levels and add-ons sit beside the linked library groups; the request
 * builder sends group picks as add-ons, which is how the order-item contract
 * carries them (the server indexes every option id on the menu in one map).
 */
export interface LineChoices {
  readonly sizeId: string | null;
  readonly spiceLevelId: string | null;
  readonly addOnIds: readonly string[];
  /** Picks per linked group, keyed by group id. */
  readonly groups: Readonly<Record<string, readonly string[]>>;
  readonly removals: readonly string[];
  readonly notes: string;
}

export const MAX_NOTES_LENGTH = 1000;

const defaultOf = (options: readonly PosOption[]) => options.find((o) => o.isDefault)?.id ?? null;

/** The starting picks: each list's default, nothing else (a required group stays empty). */
export function defaultChoices(item: PosItem): LineChoices {
  return {
    sizeId: defaultOf(item.sizes) ?? (item.sizes.length === 1 ? item.sizes[0]!.id : null),
    spiceLevelId: defaultOf(item.spiceLevels),
    addOnIds: [],
    groups: Object.fromEntries(
      item.groups.map((g) => {
        const defaults = g.options.filter((o) => o.isDefault).map((o) => o.id).slice(0, g.max);
        return [g.id, defaults];
      }),
    ),
    removals: [],
    notes: '',
  };
}

/** The rule a group states, in words ("Pick 1", "Pick up to 2", "Pick 1–3"). */
export function groupRuleText(g: Pick<PosModifierGroup, 'min' | 'max'>): string {
  if (g.min === g.max) return `Pick ${g.min}`;
  if (g.min === 0) return g.max === 1 ? 'Optional' : `Up to ${g.max}`;
  return `Pick ${g.min}–${g.max}`;
}

/**
 * Toggle an option in a group, respecting its maximum: a pick-one group
 * swaps; a full multi-pick group refuses the extra option (the UI disables
 * it rather than silently dropping another pick).
 */
export function toggleGroupOption(
  choices: LineChoices,
  group: PosModifierGroup,
  optionId: string,
): LineChoices {
  const current = choices.groups[group.id] ?? [];
  let next: string[];
  if (current.includes(optionId)) {
    next = current.filter((id) => id !== optionId);
  } else if (group.max === 1) {
    next = [optionId];
  } else if (current.length >= group.max) {
    return choices;
  } else {
    next = [...current, optionId];
  }
  // Keep the menu's order, so two identical picks hash the same.
  const order = group.options.map((o) => o.id);
  next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { ...choices, groups: { ...choices.groups, [group.id]: next } };
}

export function toggleAddOn(choices: LineChoices, item: PosItem, optionId: string): LineChoices {
  const has = choices.addOnIds.includes(optionId);
  const order = item.addOns.map((o) => o.id);
  const next = has ? choices.addOnIds.filter((id) => id !== optionId) : [...choices.addOnIds, optionId];
  return { ...choices, addOnIds: [...next].sort((a, b) => order.indexOf(a) - order.indexOf(b)) };
}

export function toggleRemoval(choices: LineChoices, item: PosItem, removal: string): LineChoices {
  const has = choices.removals.includes(removal);
  const next = has ? choices.removals.filter((r) => r !== removal) : [...choices.removals, removal];
  return {
    ...choices,
    removals: [...next].sort((a, b) => item.removals.indexOf(a) - item.removals.indexOf(b)),
  };
}

/** Section key → the message to show; empty when the picks are complete. */
export type ChoiceErrors = Readonly<Record<string, string>>;

/**
 * The same rules the server enforces (required/min/max per group, one size
 * when an item has sizes), checked before a line is added so the cashier
 * fixes it in the dialog rather than at checkout.
 */
export function choiceErrors(item: PosItem, choices: LineChoices): ChoiceErrors {
  const errors: Record<string, string> = {};
  if (item.sizes.length > 0 && !item.sizes.some((o) => o.id === choices.sizeId)) {
    errors.size = 'Choose a size';
  }
  if (choices.spiceLevelId && !item.spiceLevels.some((o) => o.id === choices.spiceLevelId)) {
    errors.spice = 'Choose a spice level again';
  }
  for (const g of item.groups) {
    const picked = (choices.groups[g.id] ?? []).filter((id) => g.options.some((o) => o.id === id));
    if (picked.length < g.min) {
      errors[`group:${g.id}`] =
        g.min === 1 ? `Choose 1 from ${g.name}` : `Choose at least ${g.min} from ${g.name}`;
    } else if (picked.length > g.max) {
      errors[`group:${g.id}`] = `Choose at most ${g.max} from ${g.name}`;
    }
  }
  if (choices.notes.length > MAX_NOTES_LENGTH) {
    errors.notes = `Keep the note under ${MAX_NOTES_LENGTH} characters`;
  }
  return errors;
}

/**
 * The menu price of one unit with these picks, for the line label only. It
 * is a menu figure, not a total: tax, service charge and discounts come from
 * the quote (POS-FR-17).
 */
export function unitMenuPriceMinor(item: PosItem, choices: LineChoices): bigint {
  let sum = item.priceMinor;
  const price = (list: readonly PosOption[], id: string | null) =>
    (id && list.find((o) => o.id === id)?.priceMinor) || 0n;
  sum += price(item.sizes, choices.sizeId);
  sum += price(item.spiceLevels, choices.spiceLevelId);
  for (const id of choices.addOnIds) sum += price(item.addOns, id);
  for (const g of item.groups) for (const id of choices.groups[g.id] ?? []) sum += price(g.options, id);
  return sum;
}

/** The picks as short labels for a cart line ("Large", "Extra cheese", "No onion"). */
export function choiceLabels(item: PosItem, choices: LineChoices): string[] {
  const name = (list: readonly PosOption[], id: string | null) =>
    id ? (list.find((o) => o.id === id)?.name ?? null) : null;
  const labels: (string | null)[] = [
    item.sizes.length > 1 ? name(item.sizes, choices.sizeId) : null,
    name(item.spiceLevels, choices.spiceLevelId),
    ...choices.addOnIds.map((id) => name(item.addOns, id)),
    ...item.groups.flatMap((g) => (choices.groups[g.id] ?? []).map((id) => name(g.options, id))),
    ...choices.removals.map((r) => `No ${r}`),
  ];
  return labels.filter((l): l is string => !!l);
}
