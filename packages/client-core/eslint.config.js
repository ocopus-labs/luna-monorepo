import { svelteApp } from '@ocopus/config/eslint';

const config = await svelteApp({ tsconfigRootDir: import.meta.dirname });

// READ-07 (read-layer-brief §4.8, FND-FR-75): only the local store's
// adapters (`src/local/**`) open IndexedDB, plus the browser device-key store
// of the SPA's bearer session (`src/native/stores.ts`, its own database).
const STORAGE_MESSAGE =
  'Only client-core/local (the StorageAdapter) may open IndexedDB; Cache Storage is the service worker’s.';

export default [
  ...config,
  {
    files: ['src/**/*.ts'],
    ignores: ['src/local/**', 'src/native/stores.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'indexedDB', message: STORAGE_MESSAGE },
        { name: 'caches', message: STORAGE_MESSAGE },
      ],
      'no-restricted-properties': [
        'error',
        ...['window', 'self', 'globalThis'].flatMap((object) => [
          { object, property: 'indexedDB', message: STORAGE_MESSAGE },
          { object, property: 'caches', message: STORAGE_MESSAGE },
        ]),
      ],
    },
  },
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
