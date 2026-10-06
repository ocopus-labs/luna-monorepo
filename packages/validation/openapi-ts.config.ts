import { defineConfig } from '@hey-api/openapi-ts';

// zod schemas from the API contract. Only the zod plugin runs: types and the
// HTTP client come from @ocopus/contract. Output is committed and CI diffs it
// (`pnpm turbo run contract:generate`).
export default defineConfig({
  input: '../contract/openapi.json',
  output: {
    path: 'src/generated',
    clean: true,
  },
  plugins: [
    {
      name: 'zod',
      compatibilityVersion: 4,
      // One schema per component (DTO) and per operation request.
      definitions: true,
      requests: true,
      responses: true,
      metadata: false,
    },
  ],
});
