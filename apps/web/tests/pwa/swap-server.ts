import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Serves one of the two versioned builds (`build-versions.mjs`) on
 * PWA_SWAP_PORT with `vite preview`, and swaps it for the other the way a
 * deploy does: the old server stops, the new one starts on the same origin.
 * The API is the same local one the main preview uses.
 */
const web = join(dirname(fileURLToPath(import.meta.url)), '../..');
export const SWAP_PORT = Number(process.env.PWA_SWAP_PORT ?? 5190);
export const SWAP_URL = `http://localhost:${SWAP_PORT}`;
const API = process.env.E2E_API_URL ?? 'http://localhost:3016';

export type Version = 'pwa-v1' | 'pwa-v2';

export function versionsBuilt(): boolean {
  return (['pwa-v1', 'pwa-v2'] as const).every((v) =>
    existsSync(join(web, '.pwa-builds', v, 'output', 'client', 'service-worker.js')),
  );
}

let server: ChildProcess | null = null;

export async function serve(version: Version): Promise<void> {
  await stop();
  server = spawn('pnpm', ['exec', 'vite', 'preview', '--port', String(SWAP_PORT), '--strictPort'], {
    cwd: web,
    shell: true,
    stdio: 'ignore',
    // Its own process group off Windows, so stop() ends vite, not just the shell.
    detached: process.platform !== 'win32',
    env: {
      ...process.env,
      KIT_OUT_DIR: `.pwa-builds/${version}`,
      API_PROXY_TARGET: API,
      API_ORIGIN: API,
    },
  });
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${SWAP_URL}/_app/version.json`, { cache: 'no-store' });
      if (res.ok && (await res.json()).version === version) return;
    } catch {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`vite preview of ${version} did not start on ${SWAP_URL}`);
}

export async function stop(): Promise<void> {
  const running = server;
  server = null;
  if (!running?.pid) return;
  // `shell: true` on Windows: kill the whole tree, not just the shell.
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(running.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    process.kill(-running.pid, 'SIGTERM');
  }
  for (let i = 0; i < 40; i++) {
    try {
      await fetch(`${SWAP_URL}/_app/version.json`);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}
