#!/usr/bin/env node
/**
 * `pnpm --filter desktop <dev|desktop:build|typecheck|test>` (TAURI-04).
 *
 *   build    `tauri build`: the release app plus the NSIS (per-machine) and
 *            MSI installers, around apps/web/build-spa (turbo builds the SPA
 *            first). `--debug` for a debug build, `--bundles nsis` to pick.
 *   run      `tauri build --debug --no-bundle`, then start the debug exe.
 *   dev      `tauri dev` against an SPA dev server on :5194 (start it with
 *            `KIT_TARGET=spa pnpm --filter web dev --port 5194`).
 *   clippy   `cargo clippy --all-targets -- -D warnings` (the typecheck task).
 *   test     `cargo test`.
 *
 * Every build-time value comes from the environment, so CI and a local
 * build differ only in env (nothing secret is written to disk):
 *
 * - `PUBLIC_API_BASE` (required for build/run/dev): the API origin. It
 *   becomes the CSP `connect-src` (https + wss of that origin only), the
 *   updater feed URL (`/api/v1/desktop/updates/…`, BE-TAURI-05) and the only
 *   origin `open_auth_url` opens (compiled in as `OCOPUS_API_ORIGIN`).
 * - `PUBLIC_MAPBOX_TOKEN` (optional, as for build:spa): set, `connect-src`
 *   adds Mapbox's origins (MAP-1).
 * - `TAURI_UPDATER_PUBKEY`: the updater's Ed25519 public key (minisign
 *   format, from `tauri signer generate`). Without it the placeholder stays
 *   and every downloaded update fails verification (fail closed).
 * - `TAURI_SIGNING_PRIVATE_KEY` (+ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`):
 *   read by the Tauri CLI itself to sign the updater artefacts; when set,
 *   `createUpdaterArtifacts` is turned on. CI secret only; never on disk in
 *   the repo.
 * - `WINDOWS_SIGN_COMMAND`: the Authenticode signing command Tauri runs on
 *   each binary and installer (`bundle.windows.signCommand`, `%1` = the
 *   file), e.g. SSL.com eSigner CodeSignTool or `smctl sign … --input %1` for
 *   an OV certificate on a cloud HSM. Unset = unsigned (local builds).
 *
 * The overrides are passed to the CLI as `--config <json>` (merged over
 * tauri.conf.json) and to cargo as `TAURI_CONFIG`.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopConfig, parseApiOrigin, parsePosthogOrigin } from './config.mjs';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const crate = join(root, 'src-tauri');
const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js');
const [command = 'build', ...rest] = process.argv.slice(2);

function run(cmd, args, env = {}) {
  const result = spawnSync(cmd, args, {
    cwd: crate,
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** clippy/test compile the crate without the SPA: a placeholder page is embedded. */
function placeholderConfig() {
  const dist = join(crate, 'target', 'placeholder-dist');
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Luna</title>');
  return JSON.stringify({
    build: { frontendDist: dist.replaceAll('\\', '/') },
  });
}

function overrides({ requireApi }) {
  const origin = parseApiOrigin(process.env.PUBLIC_API_BASE, {
    required: requireApi,
  });
  const config = desktopConfig({
    apiOrigin: origin,
    posthogOrigin: parsePosthogOrigin(process.env.PUBLIC_POSTHOG_KEY, process.env.PUBLIC_POSTHOG_HOST),
    // The SPA's maps (MAP-1): the same env the SPA was built with.
    mapbox: !!(process.env.PUBLIC_MAPBOX_TOKEN ?? '').trim(),
    updaterPubkey: process.env.TAURI_UPDATER_PUBKEY,
    signUpdaterArtifacts: !!process.env.TAURI_SIGNING_PRIVATE_KEY,
    signCommand: process.env.WINDOWS_SIGN_COMMAND,
  });
  return { origin, config: JSON.stringify(config) };
}

const spaIndex = join(root, '..', 'web', 'build-spa', 'index.html');

// The crate targets Windows (keyring/CNG/spooler); the repo-wide
// typecheck/test on the Linux CI runner skips it, and the `desktop` CI job
// runs it on windows-latest.
if ((command === 'clippy' || command === 'test') && process.platform !== 'win32') {
  console.log(`desktop: cargo ${command} runs on Windows only (CI job "desktop"); skipped.`);
  process.exit(0);
}

switch (command) {
  case 'clippy':
    run('cargo', ['clippy', '--all-targets', '--locked', '--', '-D', 'warnings'], {
      TAURI_CONFIG: placeholderConfig(),
    });
    break;
  case 'test':
    run('cargo', ['test', '--locked', ...rest], {
      TAURI_CONFIG: placeholderConfig(),
    });
    break;
  case 'dev': {
    const { origin, config } = overrides({ requireApi: true });
    run(process.execPath, [cli, 'dev', '--config', config, ...rest], {
      OCOPUS_API_ORIGIN: origin,
    });
    break;
  }
  case 'build':
  case 'run': {
    if (!existsSync(spaIndex)) {
      console.error(
        'apps/web/build-spa is missing: run `pnpm turbo run build:spa --filter=web` (with PUBLIC_API_BASE) first.',
      );
      process.exit(1);
    }
    const { origin, config } = overrides({ requireApi: true });
    const env = { OCOPUS_API_ORIGIN: origin };
    if (command === 'run') {
      run(process.execPath, [cli, 'build', '--debug', '--no-bundle', '--config', config], env);
      run(join(crate, 'target', 'debug', 'Luna.exe'), []);
      break;
    }
    run(process.execPath, [cli, 'build', '--config', config, ...rest], env);
    // Collect the installers next to the app, like apps/mobile/dist.
    const debug = rest.includes('--debug');
    const bundle = join(crate, 'target', debug ? 'debug' : 'release', 'bundle');
    const dist = join(root, 'dist');
    mkdirSync(dist, { recursive: true });
    for (const kind of ['nsis', 'msi']) {
      const dir = join(bundle, kind);
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir)) {
        if (/\.(exe|msi|sig|zip)$/.test(f)) copyFileSync(join(dir, f), join(dist, f));
      }
    }
    console.log(`Installers in ${dist}`);
    break;
  }
  default:
    console.error(`Unknown command "${command}". Use build, run, dev, clippy or test.`);
    process.exit(1);
}
