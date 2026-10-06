import { svelteApp } from '@ocopus/config/eslint';

const config = await svelteApp({ tsconfigRootDir: import.meta.dirname });

export default [
  ...config,
  {
    // PRD 00 §14 / FND-FR-92: the core entry is framework-agnostic. Only the
    // `./svelte` subpath may import Svelte or the Svelte query adapter.
    files: ['src/**/*.ts'],
    ignores: ['src/svelte/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['svelte', 'svelte/*', '@tanstack/svelte-query'],
              message: 'Svelte imports belong in src/svelte (the client-core/svelte entry).',
            },
            {
              group: ['@ocopus/ui', '@ocopus/ui/*'],
              message: 'client-core sits below ui in the dependency direction.',
            },
          ],
        },
      ],
    },
  },
];
