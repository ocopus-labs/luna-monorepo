/**
 * What a new item's save could not finish, carried to the item's own page
 * in its query string by `ItemEditor` (the item exists by then, so the page
 * moves): fields the server dropped, a recipe it refused and (QA CAT-1) the
 * variants the generator refused, each shown there as an alert.
 *
 * CQ-29: the outlet's edit page read these but the brand item page didn't,
 * so a refused brand matrix ("The SKU pattern gives MFFK01 to both…") was
 * only ever in the address bar. Both pages read them here now.
 */
export interface EditorNotices {
  readonly dropped: readonly string[];
  readonly recipeUnsaved: string | null;
  readonly variantsUnsaved: string | null;
}

export function editorNotices(params: URLSearchParams): EditorNotices {
  return {
    dropped: (params.get('dropped') ?? '').split(',').filter(Boolean),
    recipeUnsaved: params.get('recipe') || null,
    variantsUnsaved: params.get('variants') || null,
  };
}
