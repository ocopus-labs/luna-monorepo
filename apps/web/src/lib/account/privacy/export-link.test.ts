import { describe, expect, it } from 'vitest';
import {
  exportPagePath,
  forgetExportToken,
  readExportToken,
  stashExportToken,
  tokenFromHash,
} from './export-link';

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  };
}

describe('emailed export link', () => {
  it('reads the token from the fragment only', () => {
    expect(tokenFromHash('#token=abc_DEF-123')).toBe('abc_DEF-123');
    expect(tokenFromHash('token=abc')).toBe('abc');
    expect(tokenFromHash('')).toBeNull();
    expect(tokenFromHash('#token=')).toBeNull();
    expect(tokenFromHash('#token=has space')).toBeNull();
    expect(tokenFromHash(`#token=${'a'.repeat(129)}`)).toBeNull();
  });

  it('keeps the token per export in this tab until forgotten', () => {
    const s = memoryStorage();
    stashExportToken(s, 'job-1', 'tok1');
    expect(readExportToken(s, 'job-1')).toBe('tok1');
    expect(readExportToken(s, 'job-2')).toBeNull();
    forgetExportToken(s, 'job-1');
    expect(readExportToken(s, 'job-1')).toBeNull();
  });

  it('goes to the signed-in page without the token in the URL', () => {
    expect(exportPagePath('job-1')).toBe('/dashboard/privacy/export/job-1');
  });
});
