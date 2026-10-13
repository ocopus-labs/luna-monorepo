// Auth helpers and utilities
export { createAuthConfig } from './auth.config';
export {
  SessionCache,
  staffSessionCache,
  createSessionCacheInvalidationExtension,
} from './session-cache';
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
// `BusinessType` is not re-exported here — the canonical one lives in
// `src/modules/business/config/business-types.config.ts`. A second union in
// `lib/auth` was how bar/retail/other went missing without anything failing.
export {
  getResourceLabel,
  RESOURCE_LABELS,
  type GenericResource,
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
export * from './impersonation-policy';
export * from './session-cookie';
export * from './step-up';
export * from './impersonation-auth.middleware';
export * from './device-auth';
export {
  deviceBearer,
  createDeviceSessionBinder,
  trustedOriginsFor,
  DEVICE_ID_RESPONSE_HEADER,
} from './device-bearer';
