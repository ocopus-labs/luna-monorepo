import { ConflictException } from '@nestjs/common';

/**
 * CQ-29: a style code names one product of a catalog (the brand's, or an
 * outlet's own). There is no unique index (catalogs already hold duplicates,
 * so one would break a migration): every writer checks here instead, under
 * the catalog write lock, against the live items of the draft it writes.
 * Archived items are not in a draft, so their codes are free again.
 *
 * Only a write that sets or changes an item's style code is checked: two
 * items that already share one keep saving their other fields, and the
 * owner fixes the pair by giving one of them a new code on its next edit.
 */

/** The comparison form: no case, no spaces (`MFFK 01` = `mffk01`); '' = none. */
export function normaliseStyleCode(code: string | null | undefined): string {
  return (code ?? '').replace(/\s+/g, '').toLowerCase();
}

interface StyledItem {
  readonly id: string;
  readonly name: string;
  readonly styleCode?: string | null;
}

/** The other live item of `items` whose style code is `code`, if any. */
export function styleCodeOwner<T extends StyledItem>(
  items: readonly T[],
  selfId: string,
  code: string | null | undefined,
): T | undefined {
  const key = normaliseStyleCode(code);
  if (!key) return undefined;
  return items.find(
    (other) =>
      other.id !== selfId && normaliseStyleCode(other.styleCode) === key,
  );
}

/** 409 `CATALOG_STYLE_CODE_TAKEN`, naming the code and the item that has it. */
export function styleCodeTaken(code: string, item: string): ConflictException {
  return new ConflictException({
    code: 'CATALOG_STYLE_CODE_TAKEN',
    message: `Style code "${code}" is already used by "${item}". Use another style code. If two items already share one, give one of them a new code the next time you edit it.`,
    details: { field: 'styleCode', code, item },
  });
}

/**
 * Refuses `next` as the style code of item `selfId` when another live item
 * of `items` has it. Unchanged (`previous`, compared normalised) or blank
 * passes: an existing duplicate never blocks an unrelated edit.
 */
export function assertStyleCodeFree(
  items: readonly StyledItem[],
  selfId: string,
  next: string | null | undefined,
  previous?: string | null,
): void {
  const key = normaliseStyleCode(next);
  if (!key || key === normaliseStyleCode(previous)) return;
  const owner = styleCodeOwner(items, selfId, next);
  if (owner) throw styleCodeTaken((next ?? '').trim(), owner.name);
}

/**
 * The narrowed write scope (`{ items: [itemId] }`) of a one-item edit, or
 * none when the body sets a style code: that is checked against every item,
 * so the write must plan from the whole catalog.
 */
export function oneItemScopeUnlessStyle(
  itemId: string,
  body: { readonly styleCode?: string | null },
): { items: string[] } | undefined {
  return body.styleCode?.trim() ? undefined : { items: [itemId] };
}
