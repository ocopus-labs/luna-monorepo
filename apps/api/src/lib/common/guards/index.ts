// Re-export AuthGuard from nestjs-better-auth
export { AuthGuard } from '@thallesp/nestjs-better-auth';

// Export custom guards
export { RolesGuard } from './roles.guard';
export { BusinessAccessGuard } from './business-access.guard';
export { FeatureAccessGuard } from './feature-access.guard';
// `GuestStoreGuard` (RX-08) is imported from './guest-store.guard' directly:
// it injects PrismaService, which this barrel's many importers don't need.
// `HttpAuthGuard` is imported from './http-auth.guard' directly, not from
// here: it extends a class from '@thallesp/nestjs-better-auth' at load time,
// and many specs mock that package, which would break every barrel import.
export {
  CodedThrottlerGuard,
  WS_THROTTLE_LIMITS,
  ipAndParamTracker,
  ipParamAndDeviceTracker,
} from './coded-throttler.guard';
export { RedisThrottlerStorage } from './redis-throttler-storage';
export * from './customer-auth.guard';
export {
  ImpersonationGuard,
  checkImpersonation,
  type RequestImpersonation,
} from './impersonation.guard';
export {
  ActorThrottle,
  ActorThrottlerGuard,
  actorThrottleTracker,
  ACTOR_THROTTLE_KEY,
  carriesSettle,
  INSTANT_SALE_THROTTLE,
  PAYMENT_WRITE_THROTTLE,
} from './actor-throttler.guard';
export type {
  ActorThrottleLimit,
  ActorThrottleOptions,
  ActorThrottleRequest,
} from './actor-throttler.guard';
