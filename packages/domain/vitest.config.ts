import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The pricing-parity test (FND-0a) loads the API's own pricing wrapper
// (apps/api/src/modules/order/order-line-pricing.ts), which imports
// `@ocopus/domain`. Point that at this package's sources, so the test never
// depends on a built (possibly stale or missing) `dist`.
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@ocopus\/domain$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
});
