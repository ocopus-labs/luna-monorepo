// CH-6: an app order's facts (AG-02), as the order row, its trail and its
// audit row record them.
import type { AggregatorOrder } from '../order-aggregator';

export const appOrderFacts = (app: AggregatorOrder | null | undefined) =>
  app && {
    orderSource: app.orderSource,
    channel: app.channel,
    externalOrderId: app.externalOrderId,
    taxRegime: app.taxRegime,
  };
