#!/usr/bin/env node
/**
 * `pnpm --filter mobile mobile:<sync|build|test>` (NAT-03). Turbo runs the
 * SPA build first for `mobile:sync` / `mobile:build` (turbo.json).
 *
 *   sync   cap sync android: copy apps/web/build-spa into the Android project
 *          and link the Capacitor plugins.
 *   build  sync, then Gradle: a debug APK, plus with --release an unsigned
 *          release AAB (NAT-07 signs it). Copied to apps/mobile/dist/.
 *   test   the app's and plugins' JVM unit tests (Gradle testDebugUnitTest).
 *
 * Flags: --release (build), --benchmark (build: also the `benchmark` APK, the
 * release build signed with the debug key plus WebView debugging, for
 * cold-start measurement only; never distributed), --app-link-host=<host> (App Links host for this
 * build; also MOBILE_APP_LINK_HOST), --skip-sync (build/test on the last sync),
 * --app-id-suffix=<.suffix> (local push testing only; also MOBILE_APP_ID_SUFFIX).
 *
 * Push (NAT-02): `sync` copies google-services.json from GOOGLE_SERVICES_JSON
 * (a path; on this repo's Windows dev machine it defaults to
 * tmp-inv/firebase/google-services.json at the D:/ocopus root when that exists) into
 * android/app/ (gitignored) and checks it has a client for the package being
 * built. Without one the app builds with push off; GOOGLE_SERVICES_JSON=off
 * forces push off (a test package such as `.nat12` with no Firebase client).
 *
 * Needs Node 24 + pnpm 10, JDK 21 (Android Studio's bundled JBR is used when
 * JAVA_HOME isn't 21+) and the Android SDK with platform 36 (ANDROID_HOME,
 * else the platform default location). Same toolchain handling as the NAT-00
 * spike's build.ps1, in Node so it runs on every OS.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import identityModule from './identity.cjs';
import googleServicesModule from './google-services.cjs';

const { readIdentity } = identityModule;
const { assertGoogleServicesFor, parseAppIdSuffix } = googleServicesModule;
const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const android = join(root, 'android');
const spaDir = join(root, '..', 'web', 'build-spa');
const isWindows = platform() === 'win32';

const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => !a.includes('=')));
for (const arg of rest) {
  const [k, v] = arg.split('=');
  if (k === '--app-link-host' && v) process.env.MOBILE_APP_LINK_HOST = v;
  if (k === '--app-id-suffix' && v) process.env.MOBILE_APP_ID_SUFFIX = v;
}

/** Where this repo's local dev keeps the (gitignored) Firebase file. */
const LOCAL_GOOGLE_SERVICES = 'D:\\ocopus\\tmp-inv\\firebase\\google-services.json';

function step(msg) {
  console.log(`\n==> ${msg}`);
}

function run(exe, args, cwd, extraEnv = {}) {
  // A .bat needs cmd.exe on Windows (spawn with `shell: true` is deprecated with args).
  const [file, argv] =
    isWindows && exe.endsWith('.bat') ? ['cmd.exe', ['/d', '/c', exe, ...args]] : [exe, args];
  const result = spawnSync(file, argv, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  if (result.status !== 0) {
    console.error(`${exe} ${args.join(' ')} failed (exit ${result.status ?? result.signal})`);
    process.exit(result.status ?? 1);
  }
}

function javaMajor(home) {
  const java = join(home, 'bin', isWindows ? 'java.exe' : 'java');
  if (!existsSync(java)) return 0;
  const out = spawnSync(java, ['-version'], { encoding: 'utf8' });
  const m = /version "(\d+)/.exec(`${out.stderr}${out.stdout}`);
  return m ? Number(m[1]) : 0;
}

function toolchain() {
  const sdkCandidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    isWindows && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null,
    platform() === 'darwin' ? join(homedir(), 'Library', 'Android', 'sdk') : null,
    join(homedir(), 'Android', 'Sdk'),
  ].filter(Boolean);
  const sdk = sdkCandidates.find((p) => existsSync(p));
  if (!sdk) throw new Error('Android SDK not found: set ANDROID_HOME (platform 36 + build-tools).');

  let javaHome =
    process.env.JAVA_HOME && javaMajor(process.env.JAVA_HOME) >= 21 ? process.env.JAVA_HOME : null;
  if (!javaHome) {
    const jbr = [
      isWindows ? 'C:\\Program Files\\Android\\Android Studio\\jbr' : null,
      platform() === 'darwin'
        ? '/Applications/Android Studio.app/Contents/jbr/Contents/Home'
        : null,
      '/opt/android-studio/jbr',
      join(homedir(), 'android-studio', 'jbr'),
    ].filter(Boolean);
    javaHome = jbr.find((p) => javaMajor(p) >= 21) ?? null;
  }
  if (!javaHome)
    throw new Error(
      'JDK 21 required: set JAVA_HOME to a JDK 21+ (or install Android Studio, whose JBR is used).',
    );

  // Gradle reads the SDK path from local.properties (gitignored).
  writeFileSync(
    join(android, 'local.properties'),
    `sdk.dir=${sdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}\n`,
  );
  console.log(`ANDROID_HOME=${sdk}\nJAVA_HOME=${javaHome}`);
  return { ANDROID_HOME: sdk, JAVA_HOME: javaHome };
}

function checkSpa() {
  const index = join(spaDir, 'index.html');
  if (!existsSync(index) || !readFileSync(index, 'utf8').includes('/_app/')) {
    throw new Error(
      `No SPA build at ${spaDir}. Build it first (turbo does this for mobile:sync/mobile:build):\n` +
        '  PUBLIC_API_BASE=https://api.<domain> PUBLIC_DISTRIBUTION=play pnpm --filter web build:spa',
    );
  }
  if (!existsSync(join(spaDir, '_app', 'env.js')))
    throw new Error(`${spaDir} has no _app/env.js: not a SvelteKit SPA build?`);
}

/**
 * Copy google-services.json into android/app/ (NAT-02), or remove a stale
 * one so push is cleanly off. Never printed: it holds the Firebase API key.
 */
function googleServices(appId) {
  const suffix = parseAppIdSuffix(process.env.MOBILE_APP_ID_SUFFIX);
  const packageName = `${appId}${suffix}`;
  const dest = join(android, 'app', 'google-services.json');
  const explicit = process.env.GOOGLE_SERVICES_JSON?.trim();
  // `off` builds with push off even where the local file exists (a test
  // package such as `.nat12` that has no Firebase client).
  const src =
    explicit === 'off'
      ? ''
      : explicit || (isWindows && existsSync(LOCAL_GOOGLE_SERVICES) ? LOCAL_GOOGLE_SERVICES : '');
  if (!src) {
    if (existsSync(dest)) rmSync(dest);
    console.warn(`No GOOGLE_SERVICES_JSON: building ${packageName} with push off.`);
    return;
  }
  if (!existsSync(src)) throw new Error(`GOOGLE_SERVICES_JSON points at a missing file: ${src}`);
  const { projectId } = assertGoogleServicesFor(readFileSync(src, 'utf8'), packageName, appId);
  copyFileSync(src, dest);
  console.log(`Push: google-services.json for ${packageName} (Firebase project ${projectId}).`);
  if (suffix) console.warn(`App id suffix ${suffix}: a local test build. Never ship it.`);
}

function sync() {
  checkSpa();
  const identity = readIdentity();
  googleServices(identity.appId);
  step(`cap sync android (${identity.appId}, App Links host ${identity.appLinkHost})`);
  const cli = join(dirname(require.resolve('@capacitor/cli/package.json')), 'bin', 'capacitor');
  run(process.execPath, [cli, 'sync', 'android'], root);
}

function gradle(tasks, env) {
  const gradlew = join(android, isWindows ? 'gradlew.bat' : 'gradlew');
  run(gradlew, [...tasks, '--console=plain'], android, env);
}

function copyOut(from, name) {
  const dist = join(root, 'dist');
  mkdirSync(dist, { recursive: true });
  const to = join(dist, name);
  copyFileSync(from, to);
  console.log(`${to}  (${(statSync(to).size / 1024 / 1024).toFixed(1)} MB)`);
  return to;
}

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

try {
  switch (command) {
    case 'sync':
      sync();
      break;
    case 'build': {
      const env = toolchain();
      if (!flags.has('--skip-sync')) sync();
      const release = flags.has('--release') || process.env.MOBILE_RELEASE === '1';
      const benchmark = flags.has('--benchmark');
      step(
        `Gradle: assembleDebug${release ? ' + bundleRelease (unsigned)' : ''}${benchmark ? ' + assembleBenchmark' : ''}`,
      );
      gradle(
        [
          'assembleDebug',
          ...(release ? ['bundleRelease'] : []),
          ...(benchmark ? ['assembleBenchmark'] : []),
        ],
        env,
      );
      step('Done');
      copyOut(
        join(android, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
        `luna-${version}-debug.apk`,
      );
      if (benchmark) {
        copyOut(
          join(android, 'app', 'build', 'outputs', 'apk', 'benchmark', 'app-benchmark.apk'),
          `luna-${version}-benchmark.apk`,
        );
      }
      if (release) {
        copyOut(
          join(android, 'app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab'),
          `luna-${version}-release-unsigned.aab`,
        );
      }
      break;
    }
    case 'test': {
      const env = toolchain();
      if (!existsSync(join(android, 'capacitor.settings.gradle'))) {
        throw new Error(
          'Run `pnpm --filter mobile mobile:sync` once first (it links the plugin projects).',
        );
      }
      step('Gradle: app + plugin unit tests');
      gradle(
        [
          ':app:testDebugUnitTest',
          ':ocopus-capacitor-device:testDebugUnitTest',
          ':ocopus-capacitor-hub:testDebugUnitTest',
          ':ocopus-capacitor-print:testDebugUnitTest',
          ':ocopus-capacitor-store:testDebugUnitTest',
        ],
        env,
      );
      break;
    }
    default:
      console.error(
        'usage: node scripts/mobile.mjs <sync|build|test> [--release] [--benchmark] [--app-link-host=<host>] [--app-id-suffix=<.suffix>] [--skip-sync]',
      );
      process.exit(2);
  }
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
