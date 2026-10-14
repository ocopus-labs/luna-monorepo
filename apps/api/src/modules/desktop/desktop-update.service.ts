import { readFileSync } from 'fs';
import { Injectable, Logger } from '@nestjs/common';
import type { DesktopUpdateDto } from './dto/desktop-update.dto';

/**
 * The desktop app's update feed (BE-TAURI-05, tauri-offline-brief §3.12).
 *
 * The release pipeline publishes the installers and their Ed25519 signatures
 * to object storage and hands the API one manifest, in Tauri's static JSON
 * format, through the environment:
 *
 * - `DESKTOP_UPDATE_MANIFEST`: the manifest JSON itself, or
 * - `DESKTOP_UPDATE_MANIFEST_FILE`: a path to it (a mounted file).
 *
 * ```json
 * { "version": "0.2.0", "notes": "…", "pub_date": "2026-11-01T00:00:00Z",
 *   "platforms": { "windows-x86_64": { "signature": "<.sig contents>",
 *                                       "url": "https://cdn…/Luna_0.2.0_x64-setup.exe" } } }
 * ```
 *
 * The API never signs anything and holds no key: the signature is made in CI
 * with the private key and checked by the app with the public key baked into
 * it, so a tampered manifest can't install anything. No manifest means "no
 * update" (204), never an error. Staged rollout (a percentage per business)
 * is a later step on top of this.
 */

export const DESKTOP_TARGETS = ['windows', 'linux', 'darwin'] as const;
export const DESKTOP_ARCHES = ['x86_64', 'aarch64', 'i686', 'armv7'] as const;

const VERSION_RE =
  /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z.-]{1,40}))?$/;

interface PlatformEntry {
  signature: string;
  url: string;
}

export interface DesktopManifest {
  version: string;
  notes: string | null;
  pubDate: string | null;
  platforms: Record<string, PlatformEntry>;
}

export function parseVersion(
  raw: string,
): { core: [number, number, number]; pre: string | null } | null {
  const m = VERSION_RE.exec(raw.trim().replace(/^v/, ''));
  if (!m) return null;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ?? null,
  };
}

/** Semver precedence, enough for app releases: a pre-release sorts below its release. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < 3; i++) {
    if (va.core[i] !== vb.core[i]) return va.core[i] - vb.core[i];
  }
  if (va.pre === vb.pre) return 0;
  if (va.pre === null) return 1;
  if (vb.pre === null) return -1;
  return va.pre < vb.pre ? -1 : 1;
}

function isHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

/** A manifest as published, or null when it's missing or malformed. */
export function parseManifest(raw: unknown): DesktopManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.version !== 'string' || !parseVersion(m.version)) return null;
  if (!m.platforms || typeof m.platforms !== 'object') return null;
  const platforms: Record<string, PlatformEntry> = {};
  for (const [key, value] of Object.entries(
    m.platforms as Record<string, unknown>,
  )) {
    const p = value as Record<string, unknown> | null;
    if (!p || typeof p.signature !== 'string' || !p.signature.trim()) continue;
    if (p.signature.length > 4096 || !isHttpsUrl(p.url)) continue;
    platforms[key] = { signature: p.signature, url: p.url };
  }
  return {
    version: m.version.trim().replace(/^v/, ''),
    notes: typeof m.notes === 'string' ? m.notes.slice(0, 4000) : null,
    pubDate: typeof m.pub_date === 'string' ? m.pub_date : null,
    platforms,
  };
}

/** What the feed answers for one installed app: the update, or null (204). */
export function updateFor(
  manifest: DesktopManifest | null,
  target: string,
  arch: string,
  current: string,
): DesktopUpdateDto | null {
  if (!manifest) return null;
  if (compareVersions(manifest.version, current) <= 0) return null;
  const entry = manifest.platforms[`${target}-${arch}`];
  if (!entry) return null;
  return {
    version: manifest.version,
    notes: manifest.notes ?? '',
    pub_date: manifest.pubDate,
    url: entry.url,
    signature: entry.signature,
  };
}

export function isDesktopTarget(v: string): boolean {
  return (DESKTOP_TARGETS as readonly string[]).includes(v);
}

export function isDesktopArch(v: string): boolean {
  return (DESKTOP_ARCHES as readonly string[]).includes(v);
}

export function isVersion(v: string): boolean {
  return v.length <= 64 && parseVersion(v) !== null;
}

const CACHE_MS = 60_000;

@Injectable()
export class DesktopUpdateService {
  private readonly logger = new Logger(DesktopUpdateService.name);
  private cached: { at: number; manifest: DesktopManifest | null } | null =
    null;

  constructor(
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly now: () => number = Date.now,
  ) {}

  manifest(): DesktopManifest | null {
    const at = this.now();
    if (this.cached && at - this.cached.at < CACHE_MS)
      return this.cached.manifest;
    let manifest: DesktopManifest | null = null;
    const inline = this.env.DESKTOP_UPDATE_MANIFEST?.trim();
    const file = this.env.DESKTOP_UPDATE_MANIFEST_FILE?.trim();
    try {
      const raw = inline || (file ? readFileSync(file, 'utf8') : '');
      manifest = raw ? parseManifest(JSON.parse(raw)) : null;
      if (raw && !manifest) {
        this.logger.warn('The desktop update manifest is malformed; ignored.');
      }
    } catch {
      this.logger.warn("The desktop update manifest couldn't be read.");
    }
    this.cached = { at, manifest };
    return manifest;
  }

  latest(
    target: string,
    arch: string,
    current: string,
  ): DesktopUpdateDto | null {
    return updateFor(this.manifest(), target, arch, current);
  }
}
