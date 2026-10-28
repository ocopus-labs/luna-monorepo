// `use` comes through the core module, not straight from `echarts/core`:
// that static import tells the bundler a part never loads without the core,
// so every ECharts module the core reaches stays in the one core chunk
// instead of being cut into dozens of small chunks shared with the parts.
import { use } from '../runtime';

/** What `use()` takes: ECharts series, components, features and renderers. */
export type EChartsExtension = Parameters<typeof use>[0];

/**
 * A part's `register()`: `use()` its extensions the first time it is called.
 * Registration runs inside the call, never at module top level: `@ocopus/ui`
 * is marked side-effect free, so a bare top-level `use()` would be
 * tree-shaken away (the same reason as `initChart` in ../runtime.ts).
 */
export function registerOnce(extensions: EChartsExtension): () => void {
  let registered = false;
  return () => {
    if (registered) return;
    use(extensions);
    registered = true;
  };
}
