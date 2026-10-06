import { svelteApp } from '@ocopus/config/eslint';
import svelteConfig from './svelte.config.js';

const config = await svelteApp({ tsconfigRootDir: import.meta.dirname, svelteConfig });

export default [
  ...config,
  {
    // PRD 00 §14 / FND-FR-92: ui may use domain labels but never client-core
    // state, and makes no API calls.
    files: ['src/**/*.{ts,svelte}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@ocopus/client-core', '@ocopus/client-core/*', '@ocopus/contract'],
              message: 'packages/ui sits below client-core and makes no API calls.',
            },
          ],
        },
      ],
    },
  },
];
