/**
 * Roles, permissions and the role helpers now live in `@ocopus/domain`
 * (`packages/domain/src/roles.ts`), the single source shared with the web app.
 * This file re-exports them so existing `src/lib/auth/roles.constants`
 * imports keep working; add new role logic in the package, not here.
 */
export {
  USER_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  OWNER_ROLES,
  CUSTOMER_PII_ROLES,
  CUSTOMER_MANAGER_ROLES,
  ROLE_RANK,
  hasPermission,
  getRolePermissions,
  getRoleDisplayName,
  isAdminRole,
  isOwnerRole,
  getRoleRank,
  canSeeRevenue,
  getEffectivePermissions,
  type UserRole,
} from '@ocopus/domain';
