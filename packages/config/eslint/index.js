// @ts-check
/**
 * Shared ESLint flat-config preset. Not wired into any app yet (P1 skeleton);
 * apps adopt it as they move onto the shared packages.
 *
 * Usage (eslint.config.mjs):
 *   import { base } from '@ocopus/config/eslint';
 *   export default base({ tsconfigRootDir: import.meta.dirname });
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
