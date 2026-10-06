import shared from '@ocopus/config/prettier' with { type: 'json' };

export default {
  ...shared,
  printWidth: 100,
  plugins: ['prettier-plugin-svelte', 'prettier-plugin-tailwindcss'],
  overrides: [{ files: '*.svelte', options: { parser: 'svelte' } }],
  tailwindStylesheet: './src/storybook.css',
};
