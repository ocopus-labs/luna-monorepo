import { svelteApp } from '@ocopus/config/eslint';
import svelteConfig from './svelte.config.js';

const config = await svelteApp({ tsconfigRootDir: import.meta.dirname, svelteConfig });

// UI comes from @ocopus/ui, never straight from the headless library
// (PRD 00 §13); data access goes through client-core.
const LAYERING = [
  { group: ['bits-ui', 'bits-ui/*'], message: 'Use the @ocopus/ui component instead.' },
  {
    group: ['@tanstack/query-core'],
    message: 'Use @ocopus/client-core (and client-core/svelte) for the query layer.',
  },
];

// TAURI-01: the capability manifest and the code that evaluates it never
// ship to a client. The app imports `@ocopus/domain/browser` and reads the
// evaluated set from `GET /business/:id/capabilities` (`uiCapabilities`);
// `scripts/check-client-bundle.mjs` checks the built client as well.
const MANIFEST_MESSAGE =
  'Import from @ocopus/domain/browser: the capability manifest stays on the API. Read access from the capability set (uiCapabilities).';
const MANIFEST_OFF_CLIENT = [
  { name: '@ocopus/domain', message: MANIFEST_MESSAGE },
  { name: '@ocopus/domain/capabilities.json', message: MANIFEST_MESSAGE },
];

export default [
  ...config,
  // Versioned builds for the PWA update tests (tests/pwa/build-versions.mjs).
  { ignores: ['.pwa-builds/**', 'src/.spa-routes/**', 'build-spa/**'] },
  {
    files: ['src/**/*.{ts,svelte}'],
    rules: {
      // The app is served at the root (no `paths.base`), and tenant hrefs are
      // built from the generated nav list at runtime, so `resolve()` adds
      // nothing here. Revisit if a base path is ever introduced.
      'svelte/no-navigation-without-resolve': 'off',
      'no-restricted-imports': ['error', { paths: MANIFEST_OFF_CLIENT, patterns: LAYERING }],
      // FND-FR-95: no hand-built API URLs; the typed clients own every path.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^\\x2Fapi\\x2F/]',
          message: 'No /api/ string literals: call the API through @ocopus/client-core.',
        },
        {
          selector: 'TemplateElement[value.raw=/^\\x2Fapi\\x2F/]',
          message: 'No /api/ string literals: call the API through @ocopus/client-core.',
        },
      ],
    },
  },
  {
    // Server-only exceptions: tests build capability sets the way the API
    // does, and the setup wizard (outside a tenant) still evaluates its few
    // controls in its server load until TAURI-02 moves it behind the API.
    files: [
      'src/**/*.test.ts',
      'src/lib/testing/**',
      'src/routes/(protected)/business/setup/+page.server.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', { patterns: LAYERING }],
    },
  },
];
