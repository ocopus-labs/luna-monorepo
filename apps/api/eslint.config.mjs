// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
  {
    // PostHog plan §1.5: the SDK lives in one module, so every event goes
    // through its catalog-typed, no-person, never-awaited capture.
    files: ['src/**/*.ts', 'test/**/*.ts'],
    ignores: ['src/modules/product-analytics/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['posthog-node', 'posthog-node/*', '@posthog/*'],
              message:
                'Use ProductAnalyticsService / ProductFlagsService from src/modules/product-analytics.',
            },
          ],
        },
      ],
    },
  },
  {
    // CAT-3 (foundations plan §3.4, docs/catalog/README.md): rows keyed only
    // by catalog_id are not tenant models (a brand catalog is shared by its
    // member businesses), so the tenant extension can't scope them. They are
    // read and written only in src/modules/catalog, through CatalogScope
    // (catalog_scope / catalog_write_scope). Outside it: no Prisma delegate
    // for them, and no include/select traversal into them from tenant rows.
    files: ['src/**/*.ts'],
    ignores: ['src/modules/catalog/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'MemberExpression[object.name=/^(prisma|tx|db|client|trx)$/][property.name=/^catalog(Category|Item|ItemFood|ItemService|ComboComponent|OptionGroup|Option|ItemOptionGroup|Group|GroupItem|Code)?$/]',
          message:
            'Catalog rows keyed by catalog_id are not tenant-scoped: access them only through src/modules/catalog (CatalogRepository / CatalogScope).',
        },
        {
          selector:
            'MemberExpression[object.property.name=/^(prisma|tx|db|client|trx)$/][property.name=/^catalog(Category|Item|ItemFood|ItemService|ComboComponent|OptionGroup|Option|ItemOptionGroup|Group|GroupItem|Code)?$/]',
          message:
            'Catalog rows keyed by catalog_id are not tenant-scoped: access them only through src/modules/catalog (CatalogRepository / CatalogScope).',
        },
        {
          selector:
            "Property[key.name=/^(include|select)$/] Property[key.name='catalog']",
          message:
            'Do not traverse into catalog rows from tenant rows; read them through src/modules/catalog (CatalogScope).',
        },
        {
          selector:
            'Property[key.name=/^catalog(Services|ServiceStaff|ServiceResources|PosTabs|OutletOverrides)$/] Property[key.name=/^(include|select)$/] Property[key.name=/^(item|catalog)$/]',
          message:
            'Do not traverse into catalog rows from outlet rows; read them through src/modules/catalog (CatalogScope).',
        },
      ],
    },
  },
);
