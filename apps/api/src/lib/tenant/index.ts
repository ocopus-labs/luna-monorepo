export { TenantContext } from './tenant-context';
export type { TenantStore } from './tenant-context';
export {
  createTenantExtension,
  makeAllOperationsHandler,
  tenantEnforcementEnabled,
  decideScope,
  CrossTenantAccessError,
  TENANT_MODELS,
  WHERE_SCOPED_OPS,
  DATA_SCOPED_OPS,
} from './tenant-extension';
export type { ScopeDecision, AllOperationsArgs } from './tenant-extension';
export { TenantContextMiddleware } from './tenant.middleware';
export {
  createImpersonationAuditExtension,
  withImpersonator,
} from './impersonation-audit-extension';
export { createAuditRedactionExtension } from './audit-redaction-extension';
