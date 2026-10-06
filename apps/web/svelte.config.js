import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  compilerOptions: { runes: true },
  kit: {
    // Node 24 in Docker (PRD 00 FND-FR-103). `node build` serves it; PORT,
    // HOST and ORIGIN come from the environment (see .env.example).
    adapter: adapter({ out: 'build', precompress: true }),
    env: { publicPrefix: 'PUBLIC_' },
  },
};

export default config;
