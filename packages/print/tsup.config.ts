import { defineConfig } from 'tsup';

// CJS for the Nest/SWC API (CommonJS), ESM for Vite consumers (the web app
// and the SPA the native shells wrap), plus .d.ts and .d.cts. The encoder
// stays external: Vite picks its `browser` build, Node its `.cjs`.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  outDir: 'dist',
  external: ['@point-of-sale/receipt-printer-encoder'],
});
