import { toPresentedError, type PresentedError } from '../errors/handlers';

/**
 * Section states (PRD 00 §6.1): every independently loaded region renders
 * exactly one of these. A failed or forbidden load is never shown as empty
 * data (G5), and `.catch(() => empty)` is banned.
 */
export type SectionState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: PresentedError; readonly stale?: T }
  | { readonly status: 'forbidden'; readonly error: PresentedError }
  | { readonly status: 'feature-disabled'; readonly error: PresentedError }
  | { readonly status: 'plan-required'; readonly error: PresentedError }
  | { readonly status: 'read-only'; readonly data: T; readonly reason: string }
  | { readonly status: 'empty' }
  | { readonly status: 'data'; readonly data: T };

export type SectionStatus = SectionState<unknown>['status'];

export interface SectionSource<T> {
  readonly status: 'pending' | 'error' | 'success';
  readonly data: T | undefined;
  readonly error: unknown;
}

export interface SectionOptions<T> {
  /** Decide whether successful data counts as empty (default: empty array). */
  isEmpty?: (data: T) => boolean;
  /** Set when writes are blocked (grace read-only, read-only role). */
  readOnlyReason?: string | null;
}

const defaultIsEmpty = (data: unknown) => Array.isArray(data) && data.length === 0;

/** Map a query-like result (TanStack `status`/`data`/`error`) to a section state. */
export function toSectionState<T>(
  source: SectionSource<T>,
  options: SectionOptions<T> = {},
): SectionState<T> {
  if (source.status === 'pending') return { status: 'loading' };
  if (source.status === 'error') {
    const error = toPresentedError(source.error);
    switch (error.kind) {
      case 'forbidden':
      case 'no-access':
        return { status: 'forbidden', error };
      case 'feature-disabled':
        return { status: 'feature-disabled', error };
      case 'plan-required':
        return { status: 'plan-required', error };
      default:
        return source.data === undefined
          ? { status: 'error', error }
          : { status: 'error', error, stale: source.data };
    }
  }
  const data = source.data as T;
  if ((options.isEmpty ?? defaultIsEmpty)(data)) return { status: 'empty' };
  if (options.readOnlyReason) return { status: 'read-only', data, reason: options.readOnlyReason };
  return { status: 'data', data };
}

/** A form may only be submitted when its load succeeded (`FND-FR-36`). */
export function canSubmit(state: SectionState<unknown>): boolean {
  return state.status === 'data' || state.status === 'empty';
}
