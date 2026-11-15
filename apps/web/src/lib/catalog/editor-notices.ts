/**
 * What a new item's save could not finish, carried to the item's own page
 * by `ItemEditor` (the item exists by then, so the page moves): fields the
 * server dropped, a recipe it refused and (QA CAT-1) the variants the
 * generator refused, each shown there as an alert.
 *
 * CQ-29: the outlet's edit page read these but the brand item page didn't,
 * so a refused brand matrix ("The SKU pattern gives MFFK01 to both…") was
 * never shown. Both pages read them here now.
 *
 * F-13: they travel in the navigation's history state (`goto(…, { state })`),
 * never in the query string. The reasons are free text from the server; read
 * from the URL, a crafted link could put any sentence in a red alert on a
 * real item page. A link can't set history state, so a notice is only ever
 * what this app's own save wrote. The cost: a reload drops the notice
 * (SvelteKit doesn't restore `page.state` on a fresh load), which is fine for
 * a one-time "this part didn't save" message.
 */
export interface EditorNotices {
  readonly dropped: readonly string[];
  readonly recipeUnsaved: string | null;
  readonly variantsUnsaved: string | null;
}

export const NO_EDITOR_NOTICES: EditorNotices = {
  dropped: [],
  recipeUnsaved: null,
  variantsUnsaved: null,
};

/** Whether there is anything to say on the item's page. */
export function hasEditorNotices(n: EditorNotices): boolean {
  return n.dropped.length > 0 || !!n.recipeUnsaved || !!n.variantsUnsaved;
}

/** The history state `ItemEditor` navigates with (empty when nothing failed). */
export function editorNoticesState(n: EditorNotices): App.PageState {
  return hasEditorNotices(n) ? { editorNotices: n } : {};
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * The notices in the page's history state. Defensive about shape: history
 * state outlives deploys, so an older or foreign value reads as none.
 */
export function editorNotices(state: App.PageState | undefined): EditorNotices {
  const raw = state?.editorNotices as Partial<Record<keyof EditorNotices, unknown>> | undefined;
  if (!raw || typeof raw !== 'object') return NO_EDITOR_NOTICES;
  return {
    dropped: Array.isArray(raw.dropped)
      ? raw.dropped.filter((f): f is string => typeof f === 'string' && f.length > 0)
      : [],
    recipeUnsaved: text(raw.recipeUnsaved),
    variantsUnsaved: text(raw.variantsUnsaved),
  };
}
