import * as fs from 'fs';
import * as path from 'path';
import { ERROR_CODES } from '@ocopus/domain';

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
    return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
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

describe('error-code registry (@ocopus/domain ERROR_CODES)', () => {
  const emitted = emittedCodes();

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
