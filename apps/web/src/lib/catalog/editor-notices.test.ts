import { describe, expect, it } from 'vitest';
import { editorNotices } from './editor-notices';

/**
 * CQ-29 (VE-13 repro): a new item whose variants the server refused moves to
 * its page with `?variants=<reason>`. The outlet page showed it; the brand
 * item page never read it, so the reason was only in the address bar. Both
 * read it through this now.
 */
describe('editorNotices', () => {
  it('reads what ItemEditor puts in the query string', () => {
    const reason = 'The SKU pattern gives MFFK01 to both Red / S and Red / M.';
    const q = new URLSearchParams(
      `dropped=${encodeURIComponent('mrp,sku')}&variants=${encodeURIComponent(reason)}`,
    );
    expect(editorNotices(q)).toEqual({
      dropped: ['mrp', 'sku'],
      recipeUnsaved: null,
      variantsUnsaved: reason,
    });
  });

  it('is empty without them', () => {
    expect(editorNotices(new URLSearchParams(''))).toEqual({
      dropped: [],
      recipeUnsaved: null,
      variantsUnsaved: null,
    });
  });
});
