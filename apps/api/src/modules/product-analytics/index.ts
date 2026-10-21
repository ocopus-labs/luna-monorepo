export { ProductAnalyticsModule } from './product-analytics.module';
export {
  ProductAnalyticsService,
  PRODUCT_ANALYTICS_OPTIONS,
  POSTHOG_CLIENT_SETTINGS,
  ERROR_REPORT_LIMITS,
  businessDistinctId,
  type ProductAnalyticsClient,
  type ProductAnalyticsOptions,
} from './product-analytics.service';
export {
  ProductFlagsService,
  PRODUCT_FLAGS_MEMO_MS,
  type ProductFlagsSubject,
} from './product-flags.service';
export { ProductAnalyticsListeners } from './product-analytics.listeners';
export {
  assertProductAnalyticsEnv,
  productAnalyticsConfig,
  personDeleteConfig,
  personDeleteWarning,
  postHogFullyOff,
  DEFAULT_POSTHOG_HOST,
  DEFAULT_POSTHOG_APP_HOST,
  type ProductAnalyticsConfig,
  type PersonDeleteConfig,
} from './config/product-analytics.config';
