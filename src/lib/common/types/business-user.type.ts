/**
 * The membership `BusinessAccessGuard` resolved for the current request.
 *
 * The guard proves this before any handler runs and attaches it to the request,
 * so a handler that re-queries `BusinessUser` is doing work that has already
 * been done — and, worse, can reach a different answer. Two ways it diverges:
 *
 *  - `permissions` is the **per-member** list. It is seeded from
 *    `getRolePermissions(role)` when the membership is created
 *    (`team.service.ts`, `business.service.ts`) and then edited by
 *    `AuthService.grantPermission` / `revokePermission`. Deriving from the role
 *    alone silently ignores a revocation.
 *  - a franchise owner reaching one of their locations has **no `BusinessUser`
 *    row at all**; the guard resolves them through `FranchiseUser` instead. A
 *    handler querying `BusinessUser` directly finds nothing and concludes they
 *    have no access.
 */
export interface RequestBusinessUser {
  /**
   * The `BusinessUser` row's own id — what `Shift.businessUserId`,
   * `LeaveRequest.businessUserId` and `Appointment.staffId` reference.
   *
   * Optional, and the reason is the second case above: a franchise owner
   * reaching one of their locations has no membership row, so there is no id to
   * give them. A handler that needs one must say so rather than treating
   * `undefined` as "no filter" — that turns a personal list into everyone's.
   */
  id?: string;
  role: string;
  permissions: string[];
  /** True when membership came from the franchise fallback, not a direct row. */
  franchiseAccess?: boolean;
  /** Feature flags attached by the guard for `FeatureAccessGuard`. */
  restaurant?: unknown;
}
