import { describe, expect, it } from 'vitest';
import { editorNotices, editorNoticesState, NO_EDITOR_NOTICES } from './editor-notices';

/**
 * CQ-29 (VE-13 repro): a new item whose variants the server refused moves to
 * its page with the reason, shown on the outlet's and the brand's item page.
 * F-13: the reason travels in history state; the query string is never read.
 */
describe('editorNotices', () => {
  const reason = 'The SKU pattern gives MFFK01 to both Red / S and Red / M.';

  it('round-trips what ItemEditor puts in history state', () => {
    const n = { dropped: ['mrp', 'sku'], recipeUnsaved: null, variantsUnsaved: reason };
    expect(editorNotices(editorNoticesState(n))).toEqual(n);
  });

  it('sends no state when nothing failed', () => {
    expect(editorNoticesState(NO_EDITOR_NOTICES)).toEqual({});
  });

  it('is empty without them', () => {
    expect(editorNotices({})).toEqual(NO_EDITOR_NOTICES);
    expect(editorNotices(undefined)).toEqual(NO_EDITOR_NOTICES);
  });

  it('reads a malformed or foreign state value as none', () => {
    const odd = { editorNotices: { dropped: 'sku', recipeUnsaved: 3, variantsUnsaved: {} } };
    expect(editorNotices(odd as never)).toEqual(NO_EDITOR_NOTICES);
    expect(editorNotices({ editorNotices: 'x' } as never)).toEqual(NO_EDITOR_NOTICES);
  });

  it('takes no URLSearchParams: a link can’t supply notice text', () => {
    // The signature is history state only; this documents the F-13 contract.
    const q = new URLSearchParams(`variants=${encodeURIComponent(reason)}`);
    expect(editorNotices(q as never)).toEqual(NO_EDITOR_NOTICES);
  });
});
