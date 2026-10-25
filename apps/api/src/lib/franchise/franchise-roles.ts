/**
 * Franchise-level roles, as stored on `FranchiseUser.role`.
 *
 * `MEMBER` = anyone with an active membership; gates HQ *reads*.
 * `OWNER`  = mutating operations (`franchise_owner`).
 * `MONEY`  = roles that see revenue on HQ reads (franchise-plan §7 Q3: the
 * read-only viewer sees money; an area manager sees it for its own outlets,
 * which `hqScope` already narrows to; outlet STAFF never get a FranchiseUser
 * row).
 *
 * A franchise `viewer` gets the HQ console only: no access at the franchise's
 * outlets. `manager` is retired (B10, PRD 17 Q38): it can't be granted and
 * existing rows read as `viewer` (`readFranchiseRole`). `area_manager`
 * (RX-34, franchise-plan §2.7) reads HQ for the outlets in its scope and is
 * MANAGER at them (`franchiseRoleAtOutlet` in @ocopus/domain).
 */
export const FRANCHISE_ROLES = {
  OWNER: ['franchise_owner'],
  MEMBER: ['franchise_owner', 'manager', 'viewer', 'area_manager'],
  MONEY: ['franchise_owner', 'viewer', 'area_manager'],
} as const;

/** The role as clients see it: legacy `manager` reads as `viewer` (B10). */
export function readFranchiseRole(role: string): string {
  return role === 'manager' ? 'viewer' : role;
}

/** Whether a franchise role sees revenue on HQ reads (B4, plan §7 Q3). */
export function franchiseRoleSeesMoney(
  role: string | null | undefined,
): boolean {
  if (!role) return false;
  return (FRANCHISE_ROLES.MONEY as readonly string[]).includes(
    readFranchiseRole(role),
  );
}
