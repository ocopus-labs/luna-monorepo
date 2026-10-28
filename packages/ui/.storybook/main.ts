import type { StorybookConfig } from '@storybook/svelte-vite';

/**
 * `STORYBOOK_FAST=1` (UI-3, `pnpm --filter @ocopus/ui build-storybook:fast`)
 * builds without `svelte-docgen`, which is ~97% of a full build (43 min on
 * the dev box): no prop tables in Docs, everything else the same. The visual
 * baselines (`test/visual/`) are shot from that build. Run with
 * `storybook build --test` so the docs pages and source maps are skipped too.
 */
const fast = process.env.STORYBOOK_FAST === '1';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.svelte'],
  addons: ['@storybook/addon-svelte-csf', '@storybook/addon-a11y'],
  framework: { name: '@storybook/svelte-vite', options: { docgen: !fast } },
  core: { disableTelemetry: true },
};

export default config;
