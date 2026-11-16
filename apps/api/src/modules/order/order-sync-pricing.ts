import {
  capturedUnitPriceOf,
  isOrderItemInvalidError,
  orderItemInvalid as domainOrderItemInvalid,
  priceSubmittedLines,
  sameMoney,
  type OfflineFlag,
  type PricedLine,
  type PricingMenu,
  type PricingMenuItem,
  type SubmittedLine,
} from '@ocopus/domain';
import type { PriceBook } from 'src/lib/sync/price-book';

/**
 * Line pricing on the offline sync path (OFF-03a, offline-write-brief §4.1,
 * §4.2). Pure: the service loads the menus and passes them in.
 *
 * Every line is priced by the server from a menu it holds, never from the
 * device's figures: the current menu, or the price book revision R the
 * command cites when R is verified (it existed, the device could honestly
 * have had it, and the captured unit price equals R's). The captured prices
 * only choose *which* server price applies, and a mismatch costs the device
 * the honour (re-priced from today's menu, flagged). The online staleness
 * check (`basePrice` mismatch → 400) is skipped here because the server,
 * not the client, picks the price source.
 *
 * Flags (§4.8): `repriced` (captured price didn't match a verified price),
 * `priced_from_offline_menu` (charged R's price, which differs from today's),
 * `item_deleted` (only R has it), `sold_while_unavailable` (86'd or an option
 * off at replay: the kitchen may already have cooked it).
 */

/** A menu as the order service holds it: pricing plus category kitchen flags. */
export interface SyncMenu extends PricingMenu {
  items: ReadonlyArray<PricingMenuItem>;
  categories: ReadonlyArray<{
    id: string;
    requiresKitchen?: boolean;
    isActive?: boolean;
  }>;
  revision: number;
}

export interface SyncPricingInput {
  current: SyncMenu;
  /** The cited revision's price book, when it differs from the current revision. */
  book?: { revision: number; pricing: PriceBook; verified: boolean } | null;
  citedRevision: number;
  lines: ReadonlyArray<SubmittedLine>;
  capturedUnitPrices?: readonly number[];
  /**
   * ML-5 / CAT-8b: items shared with all locations (or adopted) since the
   * device captured the sale: old id → the brand item and its option map.
   * A line today's menu can't price through its old id is priced as the
   * brand item instead of refused.
   */
  aliases?: ReadonlyMap<
    string,
    { itemId: string; optionMap: Readonly<Record<string, string>> }
  >;
}

/** `line` re-addressed to its brand item (ids through the option map). */
export function aliasedLine(
  line: SubmittedLine,
  alias: { itemId: string; optionMap: Readonly<Record<string, string>> },
): SubmittedLine {
  const map = (id: string) => alias.optionMap[id] ?? id;
  const opt = <T extends { id?: string } | null | undefined>(o: T): T =>
    o && typeof o.id === 'string' ? { ...o, id: map(o.id) } : o;
  const m = line.modifiers;
  return {
    ...line,
    menuItemId: alias.itemId,
    ...(typeof line.variantId === 'string' && {
      variantId: map(line.variantId),
    }),
    ...(m != null && {
      modifiers: {
        ...m,
        ...(m.size !== undefined && { size: opt(m.size) }),
        ...(m.spiceLevel !== undefined && { spiceLevel: opt(m.spiceLevel) }),
        ...(m.addOns != null && { addOns: m.addOns.map((a) => opt(a)) }),
      },
    }),
  };
}

export interface SyncRepricedLine {
  lineIndex: number;
  menuItemId: string;
  captured: number | null;
  charged: number;
}

export interface SyncPricingResult {
  lines: PricedLine[];
  /**
   * The menu to read kitchen routing, tax fields and prep times from: the
   * current menu, with each line priced from R swapped for R's copy of the
   * item (its tax code and rate are R's, §4.1) and R-only items and
   * categories added.
   */
  menu: SyncMenu;
  flags: Set<OfflineFlag>;
  repriced: SyncRepricedLine[];
  /**
   * OFF-06 (§4.1 fallback): per line index, the unit price the server's own
   * price book holds for the cited revision when the device's captured price
   * equals it and the server charges more now. The only bound a later
   * write-off may use (never the device's figure alone): a price the device
   * claims that isn't in the book gets no write-off, only the flag.
   */
  underCharged: Map<number, number>;
}

const UNAVAILABLE_REASONS = new Set([
  'item_unavailable',
  'option_unavailable',
  'combo_component_unavailable',
  // CAT-9: a variant switched off since the capture.
  'variant_unavailable',
]);

/**
 * ML-5: a line citing an item shared with all locations since the capture
 * (gone from today's menu, an alias names its brand item). With a verified
 * cited revision it is booked as the old item exactly as captured: priced
 * from that revision's book (its price, tax, HSN, MRP and variant). With an
 * unverified one (review round 4, like any other line) or a book that can't
 * price it, it is priced as the brand item today. Either way stock follows
 * the old item to the brand item through the alias in consumption. Null for
 * every other line.
 *
 * F-17: `unavailable` is today's availability of the brand item (or an
 * option) at this outlet, whichever menu priced the line, the same rule as
 * every other line (`sold_while_unavailable` is about the replay, not the
 * price source: the kitchen may already have cooked it).
 */
function pricedAsShared(p: {
  current: PricingMenu;
  bookMenu: PricingMenu | null;
  line: SubmittedLine;
  aliases: SyncPricingInput['aliases'];
}): SharedLine | null {
  const alias = p.aliases?.get(p.line.menuItemId);
  if (!alias || 'line' in tryPrice(p.current, p.line)) return null;
  const asBrand = aliasedLine(p.line, alias);
  const unavailable = unavailableNow(p.current, asBrand);
  const asCaptured = p.bookMenu ? tryPrice(p.bookMenu, p.line) : null;
  if (asCaptured && 'line' in asCaptured) {
    return { line: asCaptured.line, fromBook: true, unavailable };
  }
  const today = tryPrice(p.current, asBrand);
  return 'line' in today
    ? { line: today.line, fromBook: false, unavailable }
    : null;
}

interface SharedLine {
  line: PricedLine;
  fromBook: boolean;
  /** The brand item (or an option) is 86'd at the outlet today. */
  unavailable: boolean;
}

/** One line from one menu, or null when the menu can't price it at all. */
function tryPrice(
  menu: PricingMenu,
  line: SubmittedLine,
): { line: PricedLine } | { error: unknown } {
  try {
    const [priced] = priceSubmittedLines(menu, [line], {
      allowUnavailable: true,
    });
    return { line: priced };
  } catch (error) {
    return { error };
  }
}

/** True when the strict (online) check refuses the line only for availability. */
function unavailableNow(menu: PricingMenu, line: SubmittedLine): boolean {
  try {
    priceSubmittedLines(menu, [line]);
    return false;
  } catch (error) {
    return (
      isOrderItemInvalidError(error) &&
      UNAVAILABLE_REASONS.has(error.details.reason)
    );
  }
}

/** CAT-9: the line is refused only because of its variant (or lack of one). */
function variantRefusal(error: unknown): boolean {
  return (
    isOrderItemInvalidError(error) &&
    typeof error.details.reason === 'string' &&
    error.details.reason.startsWith('variant_')
  );
}

/** The submitted options without their (staleness-check) prices. */
function withoutOptionPrices(
  modifiers: NonNullable<SubmittedLine['modifiers']>,
): NonNullable<SubmittedLine['modifiers']> {
  const strip = <T extends { price?: number } | null | undefined>(o: T): T => {
    if (!o) return o;
    const rest: { price?: number } = { ...(o as { price?: number }) };
    delete rest.price;
    return rest as T;
  };
  return {
    ...modifiers,
    ...(modifiers.size !== undefined && { size: strip(modifiers.size) }),
    ...(modifiers.spiceLevel !== undefined && {
      spiceLevel: strip(modifiers.spiceLevel),
    }),
    ...(modifiers.addOns != null && { addOns: modifiers.addOns.map(strip) }),
  };
}

function rethrowAt(error: unknown, lineIndex: number): never {
  if (isOrderItemInvalidError(error)) {
    throw domainOrderItemInvalid(error.message, {
      ...error.details,
      lineIndex,
    });
  }
  throw error;
}

/**
 * The line as the server prices it: the server chooses the price source, so
 * the device's basePrice and option prices (the online staleness checks) are
 * moot.
 */
function serverLine(
  submitted: SyncPricingInput['lines'][number],
): SubmittedLine {
  return {
    menuItemId: submitted.menuItemId,
    quantity: submitted.quantity,
    ...(submitted.name !== undefined && { name: submitted.name }),
    // CAT-9: the variant the device sold (required for a variant item).
    ...(typeof submitted.variantId === 'string' && {
      variantId: submitted.variantId,
    }),
    ...(submitted.modifiers != null && {
      modifiers: withoutOptionPrices(submitted.modifiers),
    }),
    // RX-20: the line's discount (worked out against the line the server
    // prices) and its seller, as the device captured them.
    ...(submitted.discount != null && { discount: submitted.discount }),
    ...(typeof submitted.soldBy === 'string' && {
      soldBy: submitted.soldBy,
    }),
  };
}

/**
 * ML-5: a line whose item was shared after the capture. Flagged for review
 * (`item_shared`), `sold_while_unavailable` when the brand item is 86'd
 * today (F-17), and `repriced` too when the charge differs from (or has no)
 * captured price.
 */
function bookShared(
  shared: SharedLine,
  at: {
    lineIndex: number;
    line: SubmittedLine;
    captured: number | undefined;
    flags: Set<OfflineFlag>;
    fromBook: Map<string, PricingMenuItem>;
    repriced: SyncRepricedLine[];
  },
): PricedLine {
  at.flags.add('item_shared');
  if (shared.unavailable) at.flags.add('sold_while_unavailable');
  if (shared.fromBook) {
    at.fromBook.set(shared.line.menuItem.id, shared.line.menuItem);
  }
  const charged = capturedUnitPriceOf(shared.line);
  if (at.captured === undefined || !sameMoney(at.captured, charged)) {
    at.flags.add('repriced');
    at.repriced.push({
      lineIndex: at.lineIndex,
      menuItemId: at.line.menuItemId,
      captured: at.captured ?? null,
      charged,
    });
  }
  return shared.line;
}

/**
 * §4.1 fallback bound: the device charged the cited revision's own price
 * for the line as captured (the server's record of it, verified or not),
 * and the server charges more now: that price, else null.
 */
function underChargedBound(at: {
  bookAny: PricingMenu | null;
  line: SubmittedLine;
  captured: number | undefined;
  chosen: PricedLine;
}): number | null {
  if (at.captured === undefined || !at.bookAny) return null;
  const known = tryPrice(at.bookAny, at.line);
  if (
    'line' in known &&
    sameMoney(at.captured, capturedUnitPriceOf(known.line)) &&
    at.captured < capturedUnitPriceOf(at.chosen) - 0.005
  ) {
    return at.captured;
  }
  return null;
}

function noteBound(
  underCharged: Map<number, number>,
  lineIndex: number,
  bound: number | null,
): void {
  if (bound !== null) underCharged.set(lineIndex, bound);
}

export function priceLinesForSync(input: SyncPricingInput): SyncPricingResult {
  const { current, book } = input;
  const flags = new Set<OfflineFlag>();
  const repriced: SyncRepricedLine[] = [];
  const fromBook = new Map<string, PricingMenuItem>();
  const citedIsCurrent = input.citedRevision === current.revision;
  const bookMenu: PricingMenu | null =
    !citedIsCurrent && book?.verified
      ? {
          items: book.pricing.items,
          modifierGroups: book.pricing.modifierGroups,
        }
      : null;
  // The cited revision's row, verified or not (published too late or too
  // early for the grant): what the server knows that revision charged.
  const bookAny: PricingMenu | null =
    !citedIsCurrent && book
      ? {
          items: book.pricing.items,
          modifierGroups: book.pricing.modifierGroups,
        }
      : null;
  const underCharged = new Map<number, number>();

  const lines = input.lines.map((submitted, lineIndex) => {
    const line = serverLine(submitted);
    const captured = input.capturedUnitPrices?.[lineIndex];
    const shared = pricedAsShared({
      current,
      bookMenu,
      line,
      aliases: input.aliases,
    });
    if (shared) {
      const booked = bookShared(shared, {
        lineIndex,
        line,
        captured,
        flags,
        fromBook,
        repriced,
      });
      noteBound(
        underCharged,
        lineIndex,
        underChargedBound({ bookAny, line, captured, chosen: booked }),
      );
      return booked;
    }
    const cur = tryPrice(current, line);
    const inCurrent = 'line' in cur;

    let chosen: PricedLine;
    if (bookMenu) {
      const r = tryPrice(bookMenu, line);
      if ('line' in r) {
        const honoured =
          captured !== undefined &&
          sameMoney(captured, capturedUnitPriceOf(r.line));
        if (honoured || !inCurrent) {
          chosen = r.line;
          fromBook.set(r.line.menuItem.id, r.line.menuItem);
          // CAT-9: refused today only for a variant reason (the item gained
          // or lost variants since R): it still exists, so it is charged
          // from R's book, never flagged deleted.
          if (!inCurrent) {
            flags.add(
              variantRefusal(cur.error)
                ? 'priced_from_offline_menu'
                : 'item_deleted',
            );
          }
          if (!honoured) {
            flags.add('repriced');
            repriced.push({
              lineIndex,
              menuItemId: line.menuItemId,
              captured: captured ?? null,
              charged: capturedUnitPriceOf(r.line),
            });
          } else if (
            inCurrent &&
            !sameMoney(
              capturedUnitPriceOf(r.line),
              capturedUnitPriceOf(cur.line),
            )
          ) {
            flags.add('priced_from_offline_menu');
          }
        } else {
          chosen = cur.line;
          flags.add('repriced');
          repriced.push({
            lineIndex,
            menuItemId: line.menuItemId,
            captured: captured ?? null,
            charged: capturedUnitPriceOf(cur.line),
          });
        }
      } else if (inCurrent) {
        // Not in R (or R can't price it) but on today's menu.
        chosen = cur.line;
        if (
          captured === undefined ||
          !sameMoney(captured, capturedUnitPriceOf(cur.line))
        ) {
          flags.add('repriced');
          repriced.push({
            lineIndex,
            menuItemId: line.menuItemId,
            captured: captured ?? null,
            charged: capturedUnitPriceOf(cur.line),
          });
        }
      } else {
        rethrowAt(cur.error, lineIndex);
      }
    } else {
      // The cited revision is the current one (verified by definition), or
      // an unverifiable one: today's menu prices it either way.
      if (!inCurrent) rethrowAt(cur.error, lineIndex);
      chosen = cur.line;
      if (
        captured !== undefined &&
        !sameMoney(captured, capturedUnitPriceOf(cur.line))
      ) {
        flags.add('repriced');
        repriced.push({
          lineIndex,
          menuItemId: line.menuItemId,
          captured,
          charged: capturedUnitPriceOf(cur.line),
        });
      } else if (captured === undefined && !citedIsCurrent) {
        // Nothing to compare and no verified revision: flag for review.
        flags.add('repriced');
        repriced.push({
          lineIndex,
          menuItemId: line.menuItemId,
          captured: null,
          charged: capturedUnitPriceOf(cur.line),
        });
      }
    }
    if (inCurrent && unavailableNow(current, line)) {
      flags.add('sold_while_unavailable');
    }
    // §4.1 fallback bound: the device charged the cited revision's own price
    // (the server's record of it), and the server charges more now.
    noteBound(
      underCharged,
      lineIndex,
      underChargedBound({ bookAny, line, captured, chosen }),
    );
    return chosen;
  });

  const currentIds = new Set(current.items.map((i) => i.id));
  const categoryIds = new Set(current.categories.map((c) => c.id));
  const menu: SyncMenu = {
    revision: current.revision,
    modifierGroups: current.modifierGroups,
    items: [
      ...current.items.map((i) => fromBook.get(i.id) ?? i),
      ...[...fromBook.values()].filter((i) => !currentIds.has(i.id)),
    ],
    categories: [
      ...current.categories,
      ...(book?.pricing.categories ?? []).filter(
        (c) =>
          !categoryIds.has(c.id) &&
          [...fromBook.values()].some((i) => i.categoryId === c.id),
      ),
    ],
  };
  return { lines, menu, flags, repriced, underCharged };
}

/**
 * Whether the device could honestly have priced from revision R (§4.1 rule
 * 1): R is in the price book, published no later than the capture (plus the
 * clock tolerance), and still current at some moment of the window the
 * device was offline in (the next revision was published after
 * `windowStart`, the grant's issue time). A revision with no successor in the
 * book must be the current one. No price book row (no backfill before
 * OFF-02a) = unverified.
 */
export function isPriceBookRevisionVerified(p: {
  book: { revision: number; publishedAt: Date } | null;
  next: { publishedAt: Date } | null;
  currentRevision: number;
  capturedAt: Date;
  windowStart: Date;
  toleranceMs: number;
}): boolean {
  if (!p.book) return false;
  if (p.book.publishedAt.getTime() > p.capturedAt.getTime() + p.toleranceMs) {
    return false;
  }
  if (!p.next) return p.book.revision === p.currentRevision;
  return p.next.publishedAt.getTime() > p.windowStart.getTime();
}

/** One `tax_settings_history.settings` row (`change_log_tax_inputs`). */
export interface TaxInputsRow {
  tax?: unknown;
  taxRate?: unknown;
  serviceCharge?: unknown;
  settingsCurrency?: unknown;
  currency?: unknown;
  country?: unknown;
  type?: unknown;
}

/**
 * Which tax inputs apply to a line captured at `capturedAt` (§4.1): the row
 * in force then, but only when the settings changed after the capture (a
 * newer row exists). No row in force then, or no change since = the current
 * settings (null): the decision for a price book without backfill.
 */
export function taxInputsAtCapture(p: {
  inForce: { settings: unknown } | null;
  changedSince: boolean;
}): TaxInputsRow | null {
  if (!p.changedSince || !p.inForce) return null;
  const s = p.inForce.settings;
  return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
}
