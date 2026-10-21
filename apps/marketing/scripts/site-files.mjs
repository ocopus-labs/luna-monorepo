// @ts-check
/**
 * Writes the Cloudflare Pages control files into dist/ after the build
 * (marketing-brief §4.6, §5): `_redirects` (301s from the old site's routes)
 * and `_headers` (caching and security headers, with a CSP whose script-src
 * carries the sha256 of every inline script Astro emitted).
 *
 * Astro ignores `_`-prefixed files in src/pages, so these can't be routes.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Old routes → new (brief §5). `/for/restaurants` is a live page again (brief §3.1). */
export const REDIRECTS = [
  ['/product', '/features'],
  ['/design-partners', '/'],
  ['/for/salons', '/for'],
  ['/for/gyms', '/for'],
  ['/for/clinics', '/for'],
  ['/about', '/'],
];

/**
 * @param {string} dir
 * @returns {Generator<string>}
 */
function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name.endsWith('.html')) yield p;
  }
}

const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g;

/** @param {string} dist */
export function inlineScriptHashes(dist) {
  const hashes = new Set();
  for (const file of htmlFiles(dist)) {
    const html = readFileSync(file, 'utf8');
    for (const m of html.matchAll(INLINE_SCRIPT)) {
      const body = m[1] ?? '';
      if (!body.trim()) continue;
      hashes.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
    }
  }
  return [...hashes].sort();
}

/** @param {string | undefined} raw */
function originOf(raw) {
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/**
 * @param {{ dist: string, env?: NodeJS.ProcessEnv }} opts
 */
export function writeSiteFiles({ dist, env = process.env }) {
  writeFileSync(
    join(dist, '_redirects'),
    REDIRECTS.map(([from, to]) => `${from}  ${to}  301`).join('\n') + '\n',
  );

  const api = originOf(env.PUBLIC_API_BASE) ?? originOf(env.API_ORIGIN);
  // PostHog plan PR 5: the lite beacon posts straight to the capture host.
  const analytics = env.PUBLIC_POSTHOG_KEY?.trim()
    ? (originOf(env.PUBLIC_POSTHOG_HOST) ?? 'https://eu.i.posthog.com')
    : null;
  const connect = ["'self'", api, analytics].filter(Boolean).join(' ');
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${inlineScriptHashes(dist).join(' ')}`.trim(),
    // Astro inlines small stylesheets and the demos position SVG with style=.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');

  const noindex = env.PUBLIC_NOINDEX === '1' || env.PUBLIC_NOINDEX === 'true';
  const headers = [
    '/*',
    `  Content-Security-Policy: ${csp}`,
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  X-Content-Type-Options: nosniff',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
    '  Cross-Origin-Opener-Policy: same-origin',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    ...(noindex ? ['  X-Robots-Tag: noindex'] : []),
    '  Cache-Control: public, max-age=0, must-revalidate',
    '',
    '/_astro/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
    '/fonts/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
    '/shots/*',
    '  Cache-Control: public, max-age=604800',
    '',
  ].join('\n');
  writeFileSync(join(dist, '_headers'), headers);
}

/** @returns {import('astro').AstroIntegration} */
export function siteFiles() {
  return {
    name: 'site-files',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        writeSiteFiles({ dist: fileURLToPath(dir) });
        logger.info('wrote _redirects and _headers');
      },
    },
  };
}
