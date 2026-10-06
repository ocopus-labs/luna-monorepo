// @ts-check
/**
 * Shared ESLint flat-config presets.
 *
 * Usage (eslint.config.js):
 *   import { base } from '@ocopus/config/eslint';
 *   export default base({ tsconfigRootDir: import.meta.dirname });
 *
 *   import { svelteApp } from '@ocopus/config/eslint';
 *   export default svelteApp({ tsconfigRootDir: import.meta.dirname });
 */
import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

/** @param {{ tsconfigRootDir: string }} options */
export function base({ tsconfigRootDir }) {
  return tseslint.config(
    { ignores: ['dist/**', 'coverage/**', '**/*.config.*'] },
    eslint.configs.recommended,
    ...tseslint.configs.recommendedTypeChecked,
    prettier,
    {
      languageOptions: {
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
      },
    },
  );
}

/**
 * Svelte 5 + TypeScript preset for apps/web, packages/ui and
 * packages/client-core. Not type-checked (svelte-check does that); the
 * convention guards (raw controls, design tokens) run before ESLint through
 * `ocopus-guards`, see `guards/web-conventions.mjs`.
 *
 * @param {{ tsconfigRootDir: string, svelteConfig?: object, ignores?: string[] }} options
 */
export async function svelteApp({ tsconfigRootDir, svelteConfig, ignores = [] }) {
  const { default: svelte } = await import('eslint-plugin-svelte');
  const { default: globals } = await import('globals');
  return tseslint.config(
    {
      ignores: [
        'dist/**',
        'build/**',
        'coverage/**',
        '.svelte-kit/**',
        'storybook-static/**',
        ...ignores,
      ],
    },
    eslint.configs.recommended,
    ...tseslint.configs.recommended,
    ...svelte.configs.recommended,
    prettier,
    ...svelte.configs.prettier,
    {
      languageOptions: {
        globals: { ...globals.browser, ...globals.node },
        parserOptions: { tsconfigRootDir },
      },
      rules: {
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
        ],
      },
    },
    {
      files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
      languageOptions: {
        parserOptions: {
          projectService: false,
          extraFileExtensions: ['.svelte'],
          parser: tseslint.parser,
          svelteConfig,
        },
      },
    },
  );
}
