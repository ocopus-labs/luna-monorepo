import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertNoMaps,
  buildDirs,
  DEFAULT_SOURCEMAP_HOST,
  findMaps,
  runSourcemaps,
  sourcemapMode,
  uploadProblem,
} from '../../../scripts/sourcemaps.mjs';

/**
 * PostHog plan PR 6: maps are uploaded and deleted, never shipped. The CLI
 * is always a stub here: nothing is uploaded from a test.
 */

const UPLOAD = {
  POSTHOG_SOURCEMAPS: 'upload',
  POSTHOG_CLI_API_KEY: 'phx_fake',
  POSTHOG_CLI_PROJECT_ID: '314295',
  GIT_SHA: 'abc123',
};

let root: string;
let client: string;
let server: string;
let kit: string;

function write(path: string, body: string) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, body);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'luna-sourcemaps-'));
  client = join(root, 'build', 'client');
  server = join(root, 'build', 'server');
  kit = join(root, '.svelte-kit', 'output');
  write(join(client, '_app/immutable/chunks/a.js'), 'console.log(1)');
  write(join(client, '_app/immutable/chunks/a.js.gz'), 'stale');
  write(join(client, '_app/immutable/chunks/a.js.map'), '{}');
  write(join(server, 'chunks/s.js.map'), '{}');
  write(join(kit, 'client/_app/immutable/chunks/a.js.map'), '{}');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const dirs = () => ({ clientDirs: [client], cleanDirs: [join(root, 'build'), kit] });

describe('sourcemaps.mjs (PostHog plan PR 6)', () => {
  it('mode: unset/off by default, upload only when asked, anything else refused', () => {
    expect(sourcemapMode({})).toBe('off');
    expect(sourcemapMode({ POSTHOG_SOURCEMAPS: 'off' })).toBe('off');
    expect(sourcemapMode({ POSTHOG_SOURCEMAPS: 'upload' })).toBe('upload');
    expect(() => sourcemapMode({ POSTHOG_SOURCEMAPS: 'yes' })).toThrow(/unset or "upload"/);
  });

  it('upload needs a key, a numeric project id and an https host (EU by default)', () => {
    expect(uploadProblem(UPLOAD)).toBeNull();
    expect(uploadProblem({ ...UPLOAD, POSTHOG_CLI_API_KEY: '' })).toMatch(/POSTHOG_CLI_API_KEY/);
    expect(uploadProblem({ ...UPLOAD, POSTHOG_CLI_PROJECT_ID: 'luna' })).toMatch(/numeric/);
    expect(uploadProblem({ ...UPLOAD, POSTHOG_CLI_HOST: 'http://eu.posthog.com' })).toMatch(
      /https/,
    );
    expect(DEFAULT_SOURCEMAP_HOST).toBe('https://eu.posthog.com');
  });

  it('default build: fails if a map is in the served output; the server bundle maps are left as before', () => {
    const cli = vi.fn(() => 0);
    expect(() => runSourcemaps({ env: {}, ...dirs(), cli, log: () => {} })).toThrow(/never ship/);
    expect(cli).not.toHaveBeenCalled();
    rmSync(join(client, '_app/immutable/chunks/a.js.map'));
    expect(runSourcemaps({ env: {}, ...dirs(), cli, log: () => {} })).toMatchObject({
      mode: 'off',
    });
    // adapter-node's own server maps: untouched without the flag.
    expect(existsSync(join(server, 'chunks/s.js.map'))).toBe(true);
  });

  it('upload: injects then uploads the client dir on the EU host, re-compresses injected chunks, deletes every map', () => {
    const calls: string[][] = [];
    const cli = vi.fn((args: string[]) => {
      calls.push(args);
      // The real inject appends a chunk id comment to each chunk.
      if (args.includes('inject'))
        appendFileSync(join(client, '_app/immutable/chunks/a.js'), '\n//# chunkId=x');
      return 0;
    });

    const res = runSourcemaps({ env: UPLOAD, ...dirs(), cli, log: () => {} });

    expect(calls).toEqual([
      ['--host', 'https://eu.posthog.com', 'sourcemap', 'inject', '--directory', client],
      [
        '--host',
        'https://eu.posthog.com',
        'sourcemap',
        'upload',
        '--directory',
        client,
        '--release-name',
        'luna-web',
        '--release-version',
        'abc123',
      ],
    ]);
    expect(res).toEqual({ mode: 'upload', uploaded: 1, deleted: 3 });
    expect(findMaps([root])).toEqual([]);
    // The precompressed copy now carries the injected bytes.
    const gz = gunzipSync(readFileSync(join(client, '_app/immutable/chunks/a.js.gz'))).toString();
    expect(gz).toContain('//# chunkId=x');
    expect(existsSync(join(client, '_app/immutable/chunks/a.js'))).toBe(true);
  });

  it('a failed upload still deletes every map, and fails the build', () => {
    const cli = vi.fn((args: string[]) => (args.includes('upload') ? 2 : 0));
    expect(() => runSourcemaps({ env: UPLOAD, ...dirs(), cli, log: () => {} })).toThrow(
      /upload failed/,
    );
    expect(findMaps([root])).toEqual([]);
  });

  it('missing credentials: no CLI call, maps deleted, build fails', () => {
    const cli = vi.fn(() => 0);
    expect(() =>
      runSourcemaps({
        env: { POSTHOG_SOURCEMAPS: 'upload' },
        ...dirs(),
        cli,
        log: () => {},
      }),
    ).toThrow(/POSTHOG_CLI_API_KEY/);
    expect(cli).not.toHaveBeenCalled();
    expect(findMaps([root])).toEqual([]);
  });

  it('upload with no maps emitted fails (the vite flag was lost)', () => {
    rmSync(join(client, '_app/immutable/chunks/a.js.map'));
    expect(() => runSourcemaps({ env: UPLOAD, ...dirs(), cli: () => 0, log: () => {} })).toThrow(
      /emitted no source maps/,
    );
  });

  it('assertNoMaps also catches precompressed maps', () => {
    write(join(client, 'x.js.map.br'), 'x');
    rmSync(join(client, '_app/immutable/chunks/a.js.map'));
    expect(() => assertNoMaps([client])).toThrow(/x\.js\.map\.br/);
  });

  it('directories: web build/ + kit output; SPA its out dir + kit output', () => {
    expect(buildDirs('/w', {})).toEqual({
      clientDirs: [join('/w', 'build', 'client')],
      cleanDirs: [join('/w', 'build'), join('/w', '.svelte-kit', 'output')],
    });
    const spa = buildDirs('/w', {}, '/w/build-spa');
    expect(spa.cleanDirs).toEqual([join('/w', '.svelte-kit', 'output')]);
    expect(spa.clientDirs).toHaveLength(1);
  });
});
