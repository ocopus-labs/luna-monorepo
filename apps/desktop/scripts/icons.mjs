#!/usr/bin/env node
/**
 * Window, taskbar and installer icons from the brand (packages/brand
 * `app-icon.svg`, the same tile as the Android launcher). Renders a 1024 px
 * PNG, runs `tauri icon`, and keeps only the files `tauri.conf.json` bundles.
 * `pnpm --filter desktop icons`; commit the result.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src-tauri', 'icons');
const brand = join(dirname(require.resolve('@ocopus/brand/package.json')), 'assets');
const KEEP = new Set(['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico']);

const work = mkdtempSync(join(tmpdir(), 'luna-icons-'));
try {
  const png = join(work, 'icon-1024.png');
  await sharp(readFileSync(join(brand, 'app-icon.svg')), { density: 384 })
    .resize(1024, 1024)
    .png()
    .toFile(png);
  const cli = join(dirname(require.resolve('@tauri-apps/cli/package.json')), 'tauri.js');
  const r = spawnSync(process.execPath, [cli, 'icon', png, '-o', out], {
    cwd: root,
    stdio: 'inherit',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
  for (const name of readdirSync(out)) {
    if (KEEP.has(name)) continue;
    rmSync(join(out, name), { recursive: true, force: true });
  }
  for (const name of KEEP) statSync(join(out, name));
} finally {
  rmSync(work, { recursive: true, force: true });
}
