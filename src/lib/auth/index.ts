// Auth helpers and utilities
export { createAuthConfig } from './auth.config';
export * from './customer-auth.config';
export { CustomerOtpRateLimiter } from './customer-otp-rate-limiter';
export { createCustomerAuthRequestMiddleware } from './customer-auth-request.middleware';
export {
  runWithCustomerOtpContext,
  getCustomerOtpContext,
  type CustomerOtpContext,
} from './customer-otp-context';
export {
  USER_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  hasPermission,
  getRolePermissions,
  getRoleDisplayName,
  isAdminRole,
  type UserRole,
} from './roles.constants';
export {
  mapBusinessResource,
  getResourceLabel,
  canPerformBusinessOperation,
  getBusinessOperations,
  type BusinessType,
} from './business-adapter';

// Re-export auth decorators and guards from common
export {
  AllowAnonymous,
  OptionalAuth,
  Session,
  Roles,
  BetterAuthRoles,
  Hook,
  BeforeHook,
  AfterHook,
  AuthGuard,
  RolesGuard,
} from '../common';
