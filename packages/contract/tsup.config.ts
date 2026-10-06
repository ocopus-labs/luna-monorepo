import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  // tsup injects `baseUrl` into its declaration build, which TypeScript 6
  // deprecates; silence that until tsup stops setting it.
  dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  outDir: 'dist',
  // openapi-fetch's CJS build has no __esModule marker, so a bundled default
  // import resolves to the namespace object under require(). Inlining it (it
  // is ~10 KB) gives both outputs the ESM implementation.
  noExternal: ['openapi-fetch'],
});
