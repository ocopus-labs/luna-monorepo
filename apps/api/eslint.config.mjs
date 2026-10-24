// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * CAT-7a (docs/catalog/README.md): the menu JSON (`menu_items.categories`,
 * renamed `categories_retired`) is retired; the catalog rows are the only
 * source of truth. No SQL string may name `menu_items` together with
 * `categories` / `categories_retired` (a template literal across its
 * parts, or a plain string), and nothing may touch the Prisma field
 * `categoriesRetired`. Migrations are SQL files (not linted); the rollback
 * tool `scripts/catalog-reproject.ts` is the one exception. `catalog_categories`
 * doesn't match (the pattern needs a word boundary before `categories`).
 */
const RETIRED_MENU_JSON = [
  {
    selector: String.raw`TemplateLiteral:has(> TemplateElement[value.raw=/\bmenu_items\b/]):has(> TemplateElement[value.raw=/\bcategories/])`,
    message:
      'The menu JSON (menu_items.categories) is retired since CAT-7a: read and write the catalog rows (src/modules/catalog).',
  },
  {
    selector: String.raw`Literal[value=/\bmenu_items\b[\s\S]*\bcategories|\bcategories[\s\S]*\bmenu_items\b/]`,
    message:
      'The menu JSON (menu_items.categories) is retired since CAT-7a: read and write the catalog rows (src/modules/catalog).',
  },
  {
    selector: "Identifier[name='categoriesRetired']",
    message:
      'CatalogHead.categoriesRetired is the retired menu JSON (CAT-7a): never read or write it; CAT-7b drops it.',
  },
];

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
        ...RETIRED_MENU_JSON,
      ],
    },
  },
  {
    // CAT-7a, everywhere the block above doesn't reach (one config block per
    // file may set no-restricted-syntax, so src/** outside the catalog gets
    // RETIRED_MENU_JSON there).
    files: [
      'src/modules/catalog/**/*.ts',
      'test/**/*.ts',
      'scripts/**/*.ts',
      'prisma/**/*.ts',
    ],
    ignores: ['scripts/catalog-reproject.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...RETIRED_MENU_JSON],
    },
  },
);
