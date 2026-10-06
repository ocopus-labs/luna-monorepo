import { defineConfig } from 'tsup';

// CJS for the Nest/SWC API (CommonJS), ESM for Vite consumers, plus .d.ts and
// .d.cts so both resolution modes get types.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'es2022',
  outDir: 'dist',
});
