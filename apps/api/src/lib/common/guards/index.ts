// Re-export AuthGuard from nestjs-better-auth
export { AuthGuard } from '@thallesp/nestjs-better-auth';

// Export custom guards
export { RolesGuard } from './roles.guard';
export { BusinessAccessGuard } from './business-access.guard';
export { FeatureAccessGuard } from './feature-access.guard';
export { CodedThrottlerGuard } from './coded-throttler.guard';
export { RedisThrottlerStorage } from './redis-throttler-storage';
export * from './customer-auth.guard';
export {
  ActorThrottle,
  ActorThrottlerGuard,
  actorThrottleTracker,
  ACTOR_THROTTLE_KEY,
} from './actor-throttler.guard';
export type {
  ActorThrottleLimit,
  ActorThrottleOptions,
  ActorThrottleRequest,
} from './actor-throttler.guard';
