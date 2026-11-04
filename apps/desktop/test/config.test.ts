import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script, no types
import {
  connectSrc,
  desktopConfig,
  parseApiOrigin,
  parsePosthogOrigin,
  socketOrigin,
} from '../scripts/config.mjs';

const crate = join(import.meta.dirname, '..', 'src-tauri');

describe('desktop build config', () => {
  it('takes only https API origins, or http on localhost', () => {
    expect(parseApiOrigin('https://api.example.in/')).toBe('https://api.example.in');
    expect(parseApiOrigin('http://localhost:3092')).toBe('http://localhost:3092');
    expect(() => parseApiOrigin('http://api.example.in')).toThrow();
    expect(() => parseApiOrigin('')).toThrow();
    expect(parseApiOrigin('', { required: false })).toBe('');
    expect(() => parseApiOrigin('not a url')).toThrow();
  });

  it('allows the API and its socket in connect-src, nothing else', () => {
    expect(socketOrigin('https://api.example.in')).toBe('wss://api.example.in');
    expect(socketOrigin('http://localhost:3092')).toBe('ws://localhost:3092');
    const csp = connectSrc('https://api.example.in');
    expect(csp).toBe(
      "'self' ipc: http://ipc.localhost https://api.example.in wss://api.example.in",
    );
    expect(csp).not.toContain('*');
  });

  it('adds the PostHog origin to connect-src only when analytics is keyed', () => {
    expect(parsePosthogOrigin('', 'https://eu.i.posthog.com')).toBe('');
    expect(parsePosthogOrigin(undefined, undefined)).toBe('');
    expect(parsePosthogOrigin('phc_abc', 'https://eu.i.posthog.com/')).toBe(
      'https://eu.i.posthog.com',
    );
    expect(() => parsePosthogOrigin('phc_abc', '')).toThrow();
    expect(() => parsePosthogOrigin('phc_abc', 'http://eu.i.posthog.com')).toThrow();
    expect(() => parsePosthogOrigin('phc_abc', 'https://eu.i.posthog.com/ingest')).toThrow();
    const off = desktopConfig({ apiOrigin: 'https://api.example.in' });
    expect(off.app.security.csp['connect-src']).not.toContain('posthog');
    const on = desktopConfig({
      apiOrigin: 'https://api.example.in',
      posthogOrigin: 'https://eu.i.posthog.com',
    });
    expect(on.app.security.csp['connect-src']).toBe(
      "'self' ipc: http://ipc.localhost https://api.example.in wss://api.example.in https://eu.i.posthog.com",
    );
  });

  it('adds the Mapbox origins to connect-src only when the SPA has a Mapbox token (MAP-1)', () => {
    const off = desktopConfig({ apiOrigin: 'https://api.example.in' });
    expect(off.app.security.csp['connect-src']).not.toContain('mapbox');
    const on = desktopConfig({ apiOrigin: 'https://api.example.in', mapbox: true });
    expect(on.app.security.csp['connect-src']).toBe(
      "'self' ipc: http://ipc.localhost https://api.example.in wss://api.example.in https://api.mapbox.com https://events.mapbox.com",
    );
    const conf = JSON.parse(
      readFileSync(join(crate, 'tauri.conf.json'), 'utf8'),
    ) as { app: { security: { csp: Record<string, string> } } };
    // GL JS runs its worker from a blob; previews and raster tiles are https images.
    expect(conf.app.security.csp['worker-src']!.split(' ')).toContain('blob:');
    expect(conf.app.security.csp['img-src']!.split(' ')).toContain('https:');
  });

  it("accepts PostHog's managed reverse proxy (any https origin) as the analytics host", () => {
    expect(parsePosthogOrigin('phc_abc', 'https://p.rohitk06.in')).toBe('https://p.rohitk06.in');
    expect(parsePosthogOrigin('phc_abc', 'https://p.rohitk06.in/')).toBe('https://p.rohitk06.in');
    expect(() => parsePosthogOrigin('phc_abc', 'https://p.rohitk06.in/ingest')).toThrow();
    const on = desktopConfig({
      apiOrigin: 'https://api.example.in',
      posthogOrigin: parsePosthogOrigin('phc_abc', 'https://p.rohitk06.in'),
    });
    const csp = on.app.security.csp['connect-src'];
    expect(csp.split(' ')).toContain('https://p.rohitk06.in');
    expect(csp).not.toContain('posthog.com');
  });

  // The recorder (posthog-js 1.438 lazy-recorder) only starts a worker for
  // canvas capture (off), from a blob URL first; a data: URL is only its
  // fallback when blob fails, so `blob:` is what the CSP must allow.
  it('lets session replay start its worker from a blob', () => {
    const conf = JSON.parse(
      readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
    ) as { app: { security: { csp: Record<string, string> } } };
    const worker = conf.app.security.csp['worker-src']!.split(' ');
    expect(worker).toContain('blob:');
  });

  it('points the updater at the API and keeps the key placeholder without one', () => {
    const c = desktopConfig({ apiOrigin: 'https://api.example.in' });
    expect(c.plugins.updater.endpoints).toEqual([
      'https://api.example.in/api/v1/desktop/updates/{{target}}/{{arch}}/{{current_version}}',
    ]);
    expect(c.plugins.updater.pubkey).toBeUndefined();
    expect(c.plugins.updater.dangerousInsecureTransportProtocol).toBeUndefined();
    expect(c.bundle.createUpdaterArtifacts).toBe(false);
    const signed = desktopConfig({
      apiOrigin: 'http://localhost:3092',
      updaterPubkey: 'PUB',
      signUpdaterArtifacts: true,
      signCommand: 'smctl sign --input %1',
    });
    expect(signed.plugins.updater.pubkey).toBe('PUB');
    expect(signed.plugins.updater.dangerousInsecureTransportProtocol).toBe(true);
    expect(signed.bundle.createUpdaterArtifacts).toBe(true);
    expect(signed.bundle.windows.signCommand).toBe('smctl sign --input %1');
  });

  it('grants the main window only our commands, never shell/fs/sql/http', () => {
    const cap = JSON.parse(readFileSync(join(crate, 'capabilities', 'main.json'), 'utf8'));
    expect(cap.windows).toEqual(['main']);
    expect(cap.remote).toBeUndefined();
    for (const p of cap.permissions as string[]) {
      expect(p).not.toMatch(/^(shell|fs|sql|http|process|updater|dialog|opener|autostart):/);
    }
    // Every command in build.rs is granted, and nothing that isn't one.
    const build = readFileSync(join(crate, 'build.rs'), 'utf8');
    const commands = [...build.matchAll(/^\s+"([a-z_]+)",$/gm)].map((m) => m[1]!);
    const granted = (cap.permissions as string[])
      .filter((p) => p.startsWith('allow-'))
      .map((p) => p.slice(6).replaceAll('-', '_'));
    expect(granted.sort()).toEqual([...commands].sort());
  });

  it('ships NSIS per-machine and MSI with the WebView2 bootstrapper and a strict CSP', () => {
    const conf = JSON.parse(readFileSync(join(crate, 'tauri.conf.json'), 'utf8'));
    expect(conf.bundle.targets).toEqual(['nsis', 'msi']);
    expect(conf.bundle.windows.nsis.installMode).toBe('perMachine');
    expect(conf.bundle.windows.webviewInstallMode.type).toBe('embedBootstrapper');
    const csp = conf.app.security.csp;
    expect(csp['script-src']).toBe("'self'");
    expect(JSON.stringify(csp)).not.toContain('unsafe-eval');
    expect(conf.app.windows.map((w: { label: string }) => w.label)).toEqual(['main']);
    expect(conf.plugins['deep-link'].desktop.schemes).toEqual(['ocopus']);
  });
});
