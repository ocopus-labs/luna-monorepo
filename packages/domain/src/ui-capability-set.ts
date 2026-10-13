import type { CapabilityReason, CapabilityResult } from './can';
import type { UiCapabilityId } from './ui-capabilities';

/**
 * The evaluated capability set a client reads (TAURI-01,
 * tauri-offline-brief §3.2): the body of
 * `GET /business/:businessId/capabilities`. Browser-safe: it holds answers
 * (ids), never the rules (routes, role lists), and it is what every
 * client's access helpers read instead of evaluating `can()` themselves.
 */

/** Reasons for the denials a UI explains; a plain role refusal is never listed. */
export type UiCapabilityDenials = Partial<
  Record<UiCapabilityId, CapabilityReason>
>;

export interface UiCapabilityEvaluation {
  readonly allowed: readonly UiCapabilityId[];
  readonly denied: UiCapabilityDenials;
}

export interface UiCapabilitySet extends UiCapabilityEvaluation {
  /**
   * `<manifestHash>:<contextHash>`: changes when the API's rules or the
   * caller's context (role, features, plan, grace, status) change. Also the
   * response's `ETag`.
   */
  readonly version: string;
  /** The caller's business role the set was evaluated for. */
  readonly role: string;
  /** The business's resolved plan tier (`FREE`, `GROWTH`, …). */
  readonly tier: string;
  /** Feature grace is open: extras the plan dropped are read-only. */
  readonly grace: boolean;
}

export interface UiCapabilities {
  readonly version: string;
  /** Whether the caller may use `id`. An id the server doesn't know is denied. */
  allowed(id: UiCapabilityId): boolean;
  /** `can()`'s result for `id`, rebuilt from the set (no `feature`). */
  result(id: UiCapabilityId): CapabilityResult;
  /** Why `id` is denied, or null when it is allowed. */
  reason(id: UiCapabilityId): CapabilityReason | null;
}

const ALLOWED: CapabilityResult = { allowed: true };
const readers = new WeakMap<UiCapabilityEvaluation, UiCapabilities>();

/** A reader over an evaluated set (memoised per set object). */
export function uiCapabilities(
  set: UiCapabilityEvaluation & { readonly version?: string },
): UiCapabilities {
  const cached = readers.get(set);
  if (cached) return cached;
  const allowed = new Set<string>(set.allowed);
  const denied = set.denied as Readonly<
    Record<string, CapabilityReason | undefined>
  >;
  const result = (id: UiCapabilityId): CapabilityResult =>
    allowed.has(id)
      ? ALLOWED
      : { allowed: false, reason: denied[id] ?? 'role' };
  const reader: UiCapabilities = {
    version: set.version ?? '',
    allowed: (id) => allowed.has(id),
    result,
    reason: (id) => {
      const r = result(id);
      return r.allowed ? null : r.reason;
    },
  };
  readers.set(set, reader);
  return reader;
}
