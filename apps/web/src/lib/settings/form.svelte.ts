import { untrack } from 'svelte';
import { ApiError, toPresentedError } from '@ocopus/client-core';

/**
 * One independently saved settings section (PRD 16 SET-FR-02, BE-SET-02).
 *
 * - The draft is seeded from the section's query and re-seeded after every
 *   load **unless the user has edits** (a background refetch never wipes
 *   typing).
 * - It can only be saved once its load succeeded (`loaded`); a failed or
 *   forbidden load leaves `loaded` false and the save bar off — defaults are
 *   never saved over real config.
 * - A 409 `SETTINGS_CONFLICT` keeps the draft on screen, sets `conflict`, and
 *   blocks Save until the user reloads the section (`reload`).
 */

export type FieldErrors = Record<string, string>;

export interface SectionFormOptions<T> {
  /**
   * A label for messages ("Identity", "Opening hours"). Pass a message
   * function (`m.settings_…`) so it follows a language change.
   */
  readonly label: string | (() => string);
  /** The loaded value, or null while loading / after a failed load. */
  readonly seed: () => T | null;
  /** Whether the user may edit it (read-only viewers never get a draft change). */
  readonly editable?: () => boolean;
  readonly validate?: (draft: T) => FieldErrors;
  /** Send the draft; resolve with the server's value (the new baseline). */
  readonly save: (draft: T) => Promise<T>;
  /** Refetch the section's query (used by Reload after a conflict). */
  readonly refetch: () => Promise<unknown>;
  /** Map a coded 4xx to a field error (`CREDENTIAL_KEY_INVALID` → `secretKey`). */
  readonly fieldFor?: (error: ApiError) => string | null;
}

const clone = <T>(v: T): T =>
  v === null || v === undefined ? v : structuredClone($state.snapshot(v) as T);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Top-level fields that differ between two drafts (at least 1); 1 for non-object drafts. */
function changedFields(draft: unknown, baseline: unknown): number {
  if (!isRecord(draft) || !isRecord(baseline)) return 1;
  const keys = new Set([...Object.keys(draft), ...Object.keys(baseline)]);
  const n = [...keys].filter((k) => !same(draft[k], baseline[k])).length;
  return Math.max(1, n);
}

export class SectionForm<T> {
  draft = $state<T | null>(null);
  baseline = $state.raw<T | null>(null);
  saving = $state(false);
  failure = $state<string | null>(null);
  conflict = $state(false);
  errors = $state<FieldErrors>({});
  /** Set after a failed Save attempt so errors show on every field. */
  tried = $state(false);
  #opts: SectionFormOptions<T>;
  #forceSeed = false;

  constructor(opts: SectionFormOptions<T>) {
    this.#opts = opts;
    $effect(() => {
      const next = opts.seed();
      untrack(() => {
        if (!next) return;
        if (this.#forceSeed || !this.baseline || !this.dirty) {
          this.#forceSeed = false;
          this.baseline = next;
          this.draft = clone(next);
        }
      });
    });
  }

  get label(): string {
    const label = this.#opts.label;
    return typeof label === 'function' ? label() : label;
  }

  get loaded(): boolean {
    return this.baseline !== null && this.draft !== null;
  }

  get editable(): boolean {
    return this.#opts.editable ? this.#opts.editable() : true;
  }

  get dirty(): boolean {
    return this.loaded && !same(this.draft, this.baseline);
  }

  /**
   * How many settings differ from the saved ones, for the FormFooter's
   * "N unsaved changes": the top-level fields of an object draft that
   * changed (at least 1 while dirty), else 1.
   */
  get changes(): number {
    return this.dirty ? changedFields(this.draft, this.baseline) : 0;
  }

  /** Errors to show now: live after a failed attempt, else only on fields already wrong. */
  get visibleErrors(): FieldErrors {
    if (!this.draft || !this.#opts.validate) return this.errors;
    return this.tried ? { ...this.#opts.validate(this.draft), ...this.errors } : this.errors;
  }

  reset(): void {
    if (this.baseline) this.draft = clone(this.baseline);
    this.failure = null;
    this.errors = {};
    this.tried = false;
  }

  /** After a conflict: take the server's copy (dropping the edits). */
  async reload(): Promise<void> {
    this.#forceSeed = true;
    this.conflict = false;
    this.failure = null;
    this.errors = {};
    this.tried = false;
    await this.#opts.refetch();
  }

  /** Validate and save; true when saved (or nothing to save). */
  async submit(): Promise<boolean> {
    if (!this.dirty || !this.draft || this.conflict || !this.editable) return !this.dirty;
    const problems = this.#opts.validate ? this.#opts.validate(this.draft) : {};
    if (Object.keys(problems).length > 0) {
      this.tried = true;
      this.failure = null;
      return false;
    }
    this.saving = true;
    this.failure = null;
    this.errors = {};
    try {
      const saved = await this.#opts.save(clone(this.draft));
      this.baseline = saved;
      this.draft = clone(saved);
      this.tried = false;
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SETTINGS_CONFLICT') {
        this.conflict = true;
        return false;
      }
      const field = error instanceof ApiError ? (this.#opts.fieldFor?.(error) ?? null) : null;
      const message = toPresentedError(error).message;
      if (field) this.errors = { [field]: message };
      else this.failure = message;
      return false;
    } finally {
      this.saving = false;
    }
  }
}

// ── Page save bar and the leave guard ────────────────────────────────────

/**
 * The forms on one settings page. The page's save bar saves every dirty
 * form in order (each with its own version) and the leave guard asks before
 * navigating away from any unsaved edit.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- forms of any draft shape
type AnyForm = SectionForm<any>;

export class PageForms {
  forms = $state.raw<AnyForm[]>([]);

  add<T>(form: SectionForm<T>): SectionForm<T> {
    this.forms = [...this.forms, form as AnyForm];
    return form;
  }

  get dirty(): AnyForm[] {
    return this.forms.filter((f) => f.dirty);
  }
  get anyDirty(): boolean {
    return this.dirty.length > 0;
  }
  get saving(): boolean {
    return this.forms.some((f) => f.saving);
  }
  /** Unsaved settings across the page's forms (FormFooter `changes`). */
  get changes(): number {
    return this.forms.reduce((n, f) => n + f.changes, 0);
  }
  /** A failed save or invalid fields after a Save attempt, in words. */
  get failure(): string | null {
    for (const f of this.forms) {
      if (f.failure) return f.failure;
    }
    return null;
  }
  get invalid(): boolean {
    return this.forms.some((f) => f.tried && Object.keys(f.visibleErrors).length > 0);
  }
  get conflicts(): AnyForm[] {
    return this.forms.filter((f) => f.conflict);
  }
  /** Dirty forms that can't be saved because their section didn't load. */
  get anyEditable(): boolean {
    return this.forms.some((f) => f.editable);
  }

  async saveAll(): Promise<boolean> {
    let ok = true;
    for (const form of this.dirty) {
      if (!(await form.submit())) ok = false;
    }
    return ok;
  }

  discardAll(): void {
    for (const form of this.forms) form.reset();
  }
}
