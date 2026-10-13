#!/usr/bin/env node
/**
 * Assembles the Capacitor webDir (www/, gitignored):
 *
 *   www/                 the TAURI-02 SPA build (apps/web/build-spa), if given
 *   www/__legacy/        optional second SPA build with build.target chrome90
 *   www/__spike/         launcher, Spike screen, gate check, harness.js,
 *                        capacitor.js, golden ticket, build-info.json
 *
 *   node tools/assemble-www.mjs [--spa <dir>|none] [--legacy <dir>|none]
 *        [--hosted-url URL] [--lan-url URL] [--api-base URL]
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(root, '..', '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const spaArg = arg('spa', join(repo, 'apps', 'web', 'build-spa'));
const legacyArg = arg('legacy', 'none');
const www = join(root, 'www');

function walk(dir) {
  let files = 0;
  let bytes = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      const r = walk(p);
      files += r.files;
      bytes += r.bytes;
    } else {
      files++;
      bytes += st.size;
    }
  }
  return { files, bytes };
}
const mb = (b) => Math.round((b / 1048576) * 10) / 10;

rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });

const info = {
  builtAt: new Date().toISOString(),
  gitSha: (() => {
    try {
      return execSync('git rev-parse --short=12 HEAD', { cwd: root }).toString().trim();
    } catch {
      return 'unknown';
    }
  })(),
  spa: { included: false },
  legacy: { included: false },
  defaults: {
    hostedUrl: arg('hosted-url', 'https://frontend.rohitk06.in/login'),
    lanUrl: arg('lan-url', 'http://192.168.1.50:5173/login'),
    apiBase: arg('api-base', 'https://backend.rohitk06.in'),
  },
};

if (spaArg !== 'none' && existsSync(join(spaArg, 'index.html'))) {
  cpSync(spaArg, www, { recursive: true });
  const w = walk(spaArg);
  info.spa = { included: true, source: spaArg, files: w.files, mb: mb(w.bytes) };
} else {
  writeFileSync(
    join(www, 'index.html'),
    '<!doctype html><meta name="viewport" content="width=device-width"><title>No SPA</title>' +
      '<p style="font:16px system-ui;padding:24px">This APK was built without the bundled SPA. ' +
      'Run <code>pnpm --filter web build:spa</code> and rebuild, or use a remote preset.</p>',
  );
}

if (legacyArg !== 'none' && existsSync(join(legacyArg, 'index.html'))) {
  cpSync(legacyArg, join(www, '__legacy'), { recursive: true });
  const w = walk(legacyArg);
  info.legacy = { included: true, source: legacyArg, files: w.files, mb: mb(w.bytes), target: 'chrome90' };
}

const spike = join(www, '__spike');
cpSync(join(root, 'launcher'), spike, { recursive: true });
cpSync(join(root, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), join(spike, 'capacitor.js'));
mkdirSync(join(spike, 'golden'), { recursive: true });
cpSync(join(root, 'golden', 'ticket.bin'), join(spike, 'golden', 'ticket.bin'));
cpSync(join(root, 'golden', 'ticket.json'), join(spike, 'golden', 'ticket.json'));
writeFileSync(join(spike, 'build-info.json'), JSON.stringify(info, null, 2));

console.log(
  `www assembled: SPA ${info.spa.included ? `${info.spa.files} files / ${info.spa.mb} MB` : 'not included'}; ` +
    `legacy ${info.legacy.included ? `${info.legacy.mb} MB` : 'not included'}; git ${info.gitSha}`,
);
