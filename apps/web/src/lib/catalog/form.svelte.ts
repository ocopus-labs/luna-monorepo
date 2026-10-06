import type * as z from 'zod';
import { fieldErrors } from '@ocopus/validation';

/**
 * Editor state for a catalog form (item, category, modifier group). The
 * draft is deep `$state`; the form is created once per opened record by a
 * `$derived` in the page (never seeded from an `$effect`, FND-FR-33), so a
 * background refetch can't overwrite unsaved edits.
 *
 * Validation timing follows the design brief §7: a field shows its error
 * after it is first left (blur) or after a submit, and from then on
 * re-validates as you type. Server field errors show until that field
 * changes.
 */
type Schema = { safeParse: (value: unknown) => z.ZodSafeParseResult<unknown> };

export class DraftForm<T extends object> {
  draft = $state() as T;
  original = $state.raw() as T;
  submitted = $state(false);
  touched = $state<Record<string, true>>({});
  server = $state<Record<string, { message: string; value: string }>>({});
  formError = $state<string | null>(null);
  busy = $state(false);
  readonly #schema: Schema;

  constructor(initial: T, schema: Schema) {
    this.original = structuredClone(initial);
    this.draft = structuredClone(initial);
    this.#schema = schema;
  }

  snapshot(): T {
    return $state.snapshot(this.draft) as T;
  }

  get dirty(): boolean {
    return JSON.stringify(this.snapshot()) !== JSON.stringify(this.original);
  }

  /** Every schema error, keyed by path (`'price'`, `'modifiers.sizes.0.name'`). */
  get allErrors(): Record<string, string> {
    const result = this.#schema.safeParse(this.snapshot());
    return result.success ? {} : fieldErrors(result.error as z.ZodError);
  }

  /** What to render: schema errors for touched fields (all after submit), plus server errors. */
  get errors(): Record<string, string> {
    const all = this.allErrors;
    const shown: Record<string, string> = {};
    for (const [path, message] of Object.entries(all)) {
      if (this.submitted || this.#touchedPath(path)) shown[path] = message;
    }
    for (const [path, { message, value }] of Object.entries(this.server)) {
      if (this.#valueAt(path) === value) shown[path] ??= message;
    }
    return shown;
  }

  get valid(): boolean {
    return Object.keys(this.allErrors).length === 0 && Object.keys(this.#liveServer()).length === 0;
  }

  /** Errors under one prefix with the prefix removed (`'modifiers.sizes'` → `'0.name'`). */
  errorsUnder(prefix: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [path, message] of Object.entries(this.errors)) {
      if (path === prefix) out[''] = message;
      else if (path.startsWith(`${prefix}.`)) out[path.slice(prefix.length + 1)] = message;
    }
    return out;
  }

  touch(path: string | undefined | null): void {
    if (path && !this.touched[path]) this.touched = { ...this.touched, [path]: true };
  }

  setServerError(path: string, message: string): void {
    this.server = { ...this.server, [path]: { message, value: this.#valueAt(path) } };
  }

  clearServerError(path: string): void {
    if (!(path in this.server)) return;
    const next = { ...this.server };
    delete next[path];
    this.server = next;
  }

  /** On submit: show everything; focus the first invalid control. */
  validate(root: HTMLElement | null): boolean {
    this.submitted = true;
    if (this.valid) return true;
    const first = Object.keys(this.errors)[0];
    if (first && root) {
      const target =
        root.querySelector<HTMLElement>(`[data-field="${first}"] :is(input, textarea, button)`) ??
        root.querySelector<HTMLElement>('[aria-invalid="true"]');
      target?.focus();
    }
    return false;
  }

  /** After a successful save: the saved draft becomes the new baseline. */
  rebase(next: T): void {
    this.original = structuredClone(next);
    this.draft = structuredClone(next);
    this.submitted = false;
    this.touched = {};
    this.server = {};
    this.formError = null;
  }

  #touchedPath(path: string): boolean {
    return Object.keys(this.touched).some((t) => path === t || path.startsWith(`${t}.`));
  }

  #liveServer() {
    return Object.fromEntries(
      Object.entries(this.server).filter(([path, s]) => this.#valueAt(path) === s.value),
    );
  }

  #valueAt(path: string): string {
    let cur: unknown = this.draft;
    for (const part of path.split('.')) {
      if (cur && typeof cur === 'object') cur = (cur as Record<string, unknown>)[part];
      else return '';
    }
    return typeof cur === 'string' ? cur : JSON.stringify(cur ?? '');
  }
}
