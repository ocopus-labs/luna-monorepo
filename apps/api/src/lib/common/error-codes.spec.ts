import * as fs from 'fs';
import * as path from 'path';
import {
  consentTransitionError,
  ERROR_CODES,
  normaliseExternalUrl,
  normaliseSocialLink,
} from '@ocopus/domain';

/**
 * Every machine-readable error code the API emits must be in the shared
 * registry (`packages/domain/src/errors.ts`), because the web app's error
 * handler map is built from it (PRD 00 §7, FND-FR-40). This greps the source
 * the same way a reviewer would: `code: 'X'` in thrown bodies, guards, filters
 * and status responses, and `wsError('X', …)` in the socket gateways.
 */
const SRC = path.resolve(__dirname, '../..');
const PATTERNS = [
  /\bcode:\s*'([A-Z][A-Z0-9_]+)'/g,
  /\bwsError\(\s*'([A-Z][A-Z0-9_]+)'/g,
];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    // Specs and their fixtures (`*.fixture.ts`, imported only by specs) fake
    // errors such as Prisma's `P2002`; the API never sends those codes.
    return p.endsWith('.ts') && !/\.(spec|fixture)\.ts$/.test(p) ? [p] : [];
  });
}

function emittedCodes(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of sourceFiles(SRC)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const re of PATTERNS) {
      for (const m of text.matchAll(re)) {
        const where = path.relative(SRC, file).split(path.sep).join('/');
        found.set(m[1], [...(found.get(m[1]) ?? []), where]);
      }
    }
  }
  return found;
}

/**
 * Codes the API emits through a variable (`code: refused`) because a shared
 * `@ocopus/domain` rule decides them, so the literal grep can't see them. Each
 * entry is verified, not trusted: the emitting file must still contain the
 * `code: <variable>` site, and the domain rule must still return the code.
 */
const DYNAMIC: Record<
  string,
  { file: string; site: RegExp; produce: () => unknown }
> = {
  CONSENT_REGRANT_REQUIRES_ATTESTATION: {
    file: 'modules/customer/customer-consent.service.ts',
    site: /const refused = consentTransitionError\([\s\S]*?code:\s*refused\b/,
    produce: () => consentTransitionError('unsubscribed', 'granted', 'import'),
  },
  // Settings › Guest pages: the shared link rules pick the code (GC1).
  STOREFRONT_LINK_INVALID: {
    file: 'modules/storefront/storefront.service.ts',
    site: /function linkError\(\s*code: StorefrontLinkError[\s\S]*?\{\s*code,/,
    produce: () => {
      const r = normaliseSocialLink('instagram', 'javascript:alert(1)');
      return 'code' in r ? r.code : null;
    },
  },
  STOREFRONT_LINK_HOST_NOT_ALLOWED: {
    file: 'modules/storefront/storefront.service.ts',
    site: /function linkError\(\s*code: StorefrontLinkError[\s\S]*?\{\s*code,/,
    produce: () => {
      const r = normaliseExternalUrl('https://www.zomato.com/pune/luna');
      return 'code' in r ? r.code : null;
    },
  },
};

describe('error-code registry (@ocopus/domain ERROR_CODES)', () => {
  const literal = emittedCodes();
  const emitted = new Map(literal);
  for (const [code, d] of Object.entries(DYNAMIC)) {
    const text = fs.readFileSync(path.join(SRC, d.file), 'utf8');
    if (d.site.test(text) && d.produce() === code) emitted.set(code, [d.file]);
  }

  it.each(Object.entries(DYNAMIC))(
    '%s is really emitted dynamically (site present, rule returns it)',
    (code, d) => {
      const text = fs.readFileSync(path.join(SRC, d.file), 'utf8');
      expect(text).toMatch(d.site);
      expect(d.produce()).toBe(code);
      // If it ever becomes a literal, drop it from DYNAMIC.
      expect(literal.has(code)).toBe(false);
    },
  );

  it('finds the codes it is supposed to scan', () => {
    // Guards against the grep silently matching nothing after a refactor.
    expect(emitted.has('FEATURE_DISABLED')).toBe(true);
    expect(emitted.has('BUSINESS_SUSPENDED')).toBe(true);
    expect(emitted.size).toBeGreaterThan(40);
  });

  it('registers every code the API emits', () => {
    const missing = [...emitted.keys()]
      .filter((code) => !(code in ERROR_CODES))
      .map((code) => `${code} (${(emitted.get(code) ?? []).join(', ')})`);
    expect(missing).toEqual([]);
  });

  it('has no registry entry the API no longer emits', () => {
    const stale = Object.keys(ERROR_CODES).filter((code) => !emitted.has(code));
    expect(stale).toEqual([]);
  });
});
