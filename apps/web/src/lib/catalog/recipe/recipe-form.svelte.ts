import {
  recipeDraftFrom,
  recipeFingerprint,
  recipeSaveBody,
  type ItemRecipe,
  type RecipeDraft,
  type RecipeLineDraft,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { lineProblemText } from './line-problem';

/**
 * The Recipe section's form state, created once per loaded recipe (never
 * from an effect, FND-FR-33). Errors are keyed `<scope>:<row>`, the scope
 * being `base` or an option id, so a 422 from the server lands on its row.
 */
export class RecipeForm {
  draft = $state<RecipeDraft>({ lines: [], stopWhenOut: true, sizes: {}, addOns: {} });
  errors = $state<Record<string, string>>({});
  #original: string;
  readonly #initial: RecipeDraft;
  /** Bumped on every edit so `dirty` re-reads the draft. */
  version = $state(0);

  constructor(recipe: ItemRecipe | null, sizeIds: readonly string[], addOnIds: readonly string[]) {
    this.#initial = recipeDraftFrom(recipe, { sizeIds, addOnIds });
    this.draft = structuredClone(this.#initial);
    this.#original = recipeFingerprint(this.draft);
  }

  /** Back to the recipe as it opened (the editor's Discard). */
  reset(): void {
    this.draft = structuredClone(this.#initial);
    this.errors = {};
    this.version += 1;
  }

  get dirty(): boolean {
    void this.version;
    return recipeFingerprint(this.draft) !== this.#original;
  }

  touch(): void {
    this.version += 1;
  }

  body() {
    return recipeSaveBody(this.draft);
  }

  /** Errors for one scope, by row index. */
  errorsFor(scope: string): Record<number, string> {
    const out: Record<number, string> = {};
    for (const [k, v] of Object.entries(this.errors)) {
      const [s, i] = k.split(':');
      if (s === scope) out[Number(i)] = v;
    }
    return out;
  }

  /** Local checks before anything is sent (an empty quantity, no ingredient). */
  validate(): boolean {
    const errors: Record<string, string> = {};
    const check = (scope: string, lines: readonly RecipeLineDraft[]) =>
      lines.forEach((l, i) => {
        const p = lineProblemText(l);
        if (p) errors[`${scope}:${i}`] = p;
      });
    check('base', this.draft.lines);
    for (const [id, s] of Object.entries(this.draft.sizes)) {
      if (s.mode === 'replace') check(id, s.lines);
      if (s.mode === 'scale' && !/^\d+(\.\d{1,3})?$/.test(s.scaleFactor.trim())) {
        errors[`${id}:scale`] = m.catalog_rec_scale_factor();
      }
    }
    for (const [id, lines] of Object.entries(this.draft.addOns)) check(id, lines);
    this.errors = errors;
    return Object.keys(errors).length === 0;
  }

  /**
   * Put a server 422 (`details.path` = `base` | `options.N`, `lineIndex`) on
   * its row. Returns false when the error names no row.
   */
  applyServerError(details: unknown, message: string): boolean {
    const d = (details ?? {}) as { path?: unknown; lineIndex?: unknown };
    if (typeof d.path !== 'string') return false;
    let scope = 'base';
    const match = /^options\.(\d+)$/.exec(d.path);
    if (match) {
      const option = this.body().options?.[Number(match[1])];
      if (!option) return false;
      scope = option.optionId;
    } else if (d.path !== 'base') {
      return false;
    }
    const row = typeof d.lineIndex === 'number' ? d.lineIndex : 0;
    this.errors = { ...this.errors, [`${scope}:${row}`]: message };
    return true;
  }
}
