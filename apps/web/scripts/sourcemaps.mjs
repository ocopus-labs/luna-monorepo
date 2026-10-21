#!/usr/bin/env node
/**
 * Source maps for PostHog error tracking (PostHog plan PR 6). Runs last in
 * `build` and `build:spa`.
 *
 * Default (`POSTHOG_SOURCEMAPS` unset): Vite emits no client maps
 * (`vite.config.ts`), and this only checks that none are in the served
 * output (`build/client`, the SPA). adapter-node's own server bundle maps
 * (`build/*.js.map`, `build/server/**`, never served) are left as before.
 *
 * `POSTHOG_SOURCEMAPS=upload` (release CI only): Vite emits `hidden` maps
 * (no `//# sourceMappingURL` in the shipped JS). This then, with PostHog's
 * CLI (`@posthog/cli`, pinned below; https://posthog.com/docs/error-tracking/upload-source-maps/cli,
 * checked 2026-10-21):
 *   1. `posthog-cli --host <app host> sourcemap inject --directory <client dir>`
 *      writes a `//# chunkId=…` comment into each JS chunk and its map;
 *   2. `posthog-cli --host <app host> sourcemap upload --directory <client dir>
 *      --release-name luna-web [--release-version $GIT_SHA]` uploads them
 *      (auth: `POSTHOG_CLI_API_KEY`, a personal key with `error tracking
 *      write` + `organization read`, and `POSTHOG_CLI_PROJECT_ID`);
 *   3. rewrites the adapter's precompressed `.gz`/`.br` copies of every chunk
 *      the inject changed (the server would otherwise serve the old bytes);
 *   4. deletes every `.map` from the build output and the kit output (turbo
 *      caches both), whether the upload worked or not, and fails if any is
 *      left: no shell, Docker image or turbo cache ever ships a map.
 * Any other value of `POSTHOG_SOURCEMAPS` fails the build.
 *
 * Usage: `node scripts/sourcemaps.mjs` (web: `build/`), or
 * `node scripts/sourcemaps.mjs --spa <out dir>` (from `build-spa.mjs`).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';

/** The CLI, run with `pnpm dlx` (a release CI step; never in tests). */
export const POSTHOG_CLI_PACKAGE = '@posthog/cli@0.18.11';
export const DEFAULT_SOURCEMAP_HOST = 'https://eu.posthog.com';
export const RELEASE_NAME = 'luna-web';

/** @param {Record<string, string | undefined>} env @returns {'off' | 'upload'} */
export function sourcemapMode(env) {
  const v = (env.POSTHOG_SOURCEMAPS ?? '').trim();
  if (v === '' || v === 'off') return 'off';
  if (v === 'upload') return 'upload';
  throw new Error(`POSTHOG_SOURCEMAPS must be unset or "upload" (got "${v}").`);
}

/**
 * What stops an upload, or null. `POSTHOG_CLI_HOST` defaults to PostHog Cloud
 * EU (the CLI's own default is US).
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function uploadProblem(env) {
  if (!(env.POSTHOG_CLI_API_KEY ?? env.POSTHOG_CLI_TOKEN ?? '').trim()) {
    return 'POSTHOG_SOURCEMAPS=upload needs POSTHOG_CLI_API_KEY (a personal API key with error tracking write + organization read).';
  }
  const project = (env.POSTHOG_CLI_PROJECT_ID ?? env.POSTHOG_CLI_ENV_ID ?? '').trim();
  if (!/^\d+$/.test(project)) {
    return 'POSTHOG_SOURCEMAPS=upload needs a numeric POSTHOG_CLI_PROJECT_ID.';
  }
  const host = sourcemapHost(env);
  if (!/^https:\/\/[^/]+$/.test(host)) {
    return `POSTHOG_CLI_HOST must be an https origin (got ${host}).`;
  }
  return null;
}

/** @param {Record<string, string | undefined>} env */
export function sourcemapHost(env) {
  return (env.POSTHOG_CLI_HOST ?? '').trim().replace(/\/+$/, '') || DEFAULT_SOURCEMAP_HOST;
}

/** @param {string} dir @returns {string[]} every file under `dir` */
function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/**
 * Map files, including precompressed copies (`x.js.map.gz`).
 * @param {readonly string[]} dirs
 */
export function findMaps(dirs) {
  // Directories may nest (build/ and build/client): each file once.
  return [...new Set(dirs.flatMap(walk))].filter((f) => /\.map(\.gz|\.br)?$/.test(f));
}

/** @param {readonly string[]} dirs @returns {number} deleted */
export function deleteMaps(dirs) {
  const maps = findMaps(dirs);
  for (const f of maps) rmSync(f, { force: true });
  return maps.length;
}

/** @param {readonly string[]} dirs */
export function assertNoMaps(dirs) {
  const left = findMaps(dirs);
  if (left.length > 0) {
    throw new Error(
      `sourcemaps: ${left.length} source map file(s) left in the build output (e.g. ${left[0]}). Maps must never ship.`,
    );
  }
}

/** @param {readonly string[]} dirs @returns {Map<string, string>} js path → sha256 */
function jsHashes(dirs) {
  const out = new Map();
  for (const f of dirs.flatMap(walk)) {
    if (/\.(m?js)$/.test(f)) out.set(f, createHash('sha256').update(readFileSync(f)).digest('hex'));
  }
  return out;
}

/**
 * Rewrites `.gz`/`.br` siblings of the files whose bytes changed.
 * @param {Map<string, string>} before
 * @param {Map<string, string>} after
 * @returns {number}
 */
function recompressChanged(before, after) {
  let n = 0;
  for (const [file, hash] of after) {
    if (before.get(file) === hash) continue;
    const bytes = readFileSync(file);
    if (existsSync(`${file}.gz`)) {
      writeFileSync(`${file}.gz`, gzipSync(bytes, { level: zlib.Z_BEST_COMPRESSION }));
      n++;
    }
    if (existsSync(`${file}.br`)) {
      writeFileSync(
        `${file}.br`,
        brotliCompressSync(bytes, {
          params: { [zlib.BROTLI_PARAM_QUALITY]: zlib.BROTLI_MAX_QUALITY },
        }),
      );
      n++;
    }
  }
  return n;
}

/**
 * @typedef {(args: string[]) => number} CliRunner Runs `posthog-cli <args>`, returns the exit code.
 * @typedef {{
 *   env: Record<string, string | undefined>,
 *   clientDirs: string[],
 *   cleanDirs: string[],
 *   cli?: CliRunner,
 *   log?: (line: string) => void,
 * }} SourcemapRun
 */

/** @type {CliRunner} */
export function defaultCli(args) {
  const r = spawnSync('pnpm', ['dlx', POSTHOG_CLI_PACKAGE, ...args], {
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  return r.status ?? 1;
}

/**
 * The whole step. Throws on any problem; maps are deleted either way.
 * @param {SourcemapRun} run
 * @returns {{ mode: 'off' | 'upload', uploaded: number, deleted: number }}
 */
export function runSourcemaps({ env, clientDirs, cleanDirs, cli = defaultCli, log = console.log }) {
  const mode = sourcemapMode(env);
  const all = [...new Set([...clientDirs, ...cleanDirs])];
  if (mode === 'off') {
    // Only the served files: adapter-node always writes maps of its own
    // server bundle (build/*.js.map, build/server/**), which no browser can
    // fetch; that output is left as it always was.
    assertNoMaps(clientDirs);
    return { mode, uploaded: 0, deleted: 0 };
  }
  /** @type {number} */
  let uploaded;
  /** @type {number} */
  let deleted;
  try {
    const problem = uploadProblem(env);
    if (problem) throw new Error(problem);
    uploaded = findMaps(clientDirs).length;
    if (uploaded === 0) {
      throw new Error(
        'POSTHOG_SOURCEMAPS=upload but the build emitted no source maps (vite build.sourcemap).',
      );
    }
    const host = sourcemapHost(env);
    const version = (env.GIT_SHA ?? '').trim();
    const before = jsHashes(clientDirs);
    for (const dir of clientDirs.filter((d) => existsSync(d))) {
      const inject = cli(['--host', host, 'sourcemap', 'inject', '--directory', dir]);
      if (inject !== 0)
        throw new Error(`posthog-cli sourcemap inject failed (${inject}) for ${dir}`);
      const upload = cli([
        '--host',
        host,
        'sourcemap',
        'upload',
        '--directory',
        dir,
        '--release-name',
        RELEASE_NAME,
        ...(version ? ['--release-version', version] : []),
      ]);
      if (upload !== 0)
        throw new Error(`posthog-cli sourcemap upload failed (${upload}) for ${dir}`);
    }
    const recompressed = recompressChanged(before, jsHashes(clientDirs));
    log(
      `sourcemaps: uploaded ${uploaded} map(s) to ${host}; re-compressed ${recompressed} file(s)`,
    );
  } finally {
    deleted = deleteMaps(all);
    if (deleted > 0) log(`sourcemaps: deleted ${deleted} map file(s) from the build output`);
  }
  assertNoMaps(all);
  return { mode, uploaded, deleted };
}

/**
 * The directories of one build.
 * @param {string} root apps/web
 * @param {Record<string, string | undefined>} env
 * @param {string} [spaOut] the SPA output (build:spa)
 */
export function buildDirs(root, env, spaOut) {
  const kitDir = join(root, env.KIT_OUT_DIR ?? '.svelte-kit');
  if (spaOut) {
    return { clientDirs: [resolve(spaOut)], cleanDirs: [join(kitDir, 'output')] };
  }
  const out = env.KIT_OUT_DIR ? join(env.KIT_OUT_DIR, 'node') : join(root, 'build');
  return {
    clientDirs: [join(out, 'client')],
    cleanDirs: [out, join(kitDir, 'output')],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const spaAt = process.argv.indexOf('--spa');
  const spaOut = spaAt >= 0 ? process.argv[spaAt + 1] : undefined;
  try {
    runSourcemaps({ env: process.env, ...buildDirs(root, process.env, spaOut) });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
