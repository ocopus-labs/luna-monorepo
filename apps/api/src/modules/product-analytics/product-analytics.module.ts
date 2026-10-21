import { Global, Module } from '@nestjs/common';
import { ProductAnalyticsService } from './product-analytics.service';
import { ProductFlagsService } from './product-flags.service';
import { ProductAnalyticsListeners } from './product-analytics.listeners';

/**
 * Product analytics, server side (PostHog plan §1.6–§1.7): business-level
 * usage events, scrubbed 5xx reports (the exception filter's sink, wired in
 * `main.ts`) and server-evaluated product flags. Global so the business
 * controller and `main.ts` reach the services without a module cycle. A
 * no-op while `POSTHOG_KEY` is unset.
 */
@Global()
@Module({
  providers: [
    ProductAnalyticsService,
    ProductFlagsService,
    ProductAnalyticsListeners,
  ],
  exports: [ProductAnalyticsService, ProductFlagsService],
})
export class ProductAnalyticsModule {}
