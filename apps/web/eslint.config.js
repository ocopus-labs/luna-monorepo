import { svelteApp } from '@ocopus/config/eslint';
import svelteConfig from './svelte.config.js';

const config = await svelteApp({ tsconfigRootDir: import.meta.dirname, svelteConfig });

export default [
  ...config,
  // Versioned builds for the PWA update tests (tests/pwa/build-versions.mjs).
  { ignores: ['.pwa-builds/**'] },
  {
    files: ['src/**/*.{ts,svelte}'],
    rules: {
      // The app is served at the root (no `paths.base`), and tenant hrefs are
      // built from the generated nav list at runtime, so `resolve()` adds
      // nothing here. Revisit if a base path is ever introduced.
      'svelte/no-navigation-without-resolve': 'off',
      // UI comes from @ocopus/ui, never straight from the headless library
      // (PRD 00 §13); data access goes through client-core.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['bits-ui', 'bits-ui/*'], message: 'Use the @ocopus/ui component instead.' },
            {
              group: ['@tanstack/query-core'],
              message: 'Use @ocopus/client-core (and client-core/svelte) for the query layer.',
            },
          ],
        },
      ],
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
];
