import { defineConfig } from 'tsup';

// CJS for the Nest/SWC API (CommonJS), ESM for Vite consumers, plus .d.ts and
// .d.cts so both resolution modes get types.
export default defineConfig({
  // `browser` is the client-safe entry (no capability manifest, TAURI-01).
  entry: {
    index: 'src/index.ts',
    browser: 'src/browser.ts',
    // RX-71: the starter library's data, its own chunk for the web picker.
    'starter-library': 'src/starter-library/index.ts',
  },
  format: ['cjs', 'esm'],
  // tsup injects `baseUrl` into its declaration build, which TypeScript 6
  // deprecates; silence that until tsup stops setting it.
  dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  outDir: 'dist',
});
