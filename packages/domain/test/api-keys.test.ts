import { describe, expect, it } from 'vitest';
import {
  API_KEY_LIMIT,
  API_KEY_MAX_EXPIRY_DAYS,
  FEATURE_SCOPES,
  SCOPE_PERMISSIONS,
  VALID_PERMISSIONS,
  WRITE_PERMISSIONS,
  apiKeyAccessLevel,
  apiKeyScopeLabel,
  buildApiKeyCatalogue,
  isWritePermission,
  scopeHasWriteAccess,
} from '../src';

const valid = new Set<string>(VALID_PERMISSIONS);

describe('SCOPE_PERMISSIONS (BE-KEY-09)', () => {
  it('covers every feature scope and nothing else', () => {
    expect(Object.keys(SCOPE_PERMISSIONS).sort()).toEqual([...FEATURE_SCOPES].sort());
  });

  it('names only real permissions', () => {
    for (const { read, write } of Object.values(SCOPE_PERMISSIONS)) {
      for (const p of [...read, ...write]) expect(valid.has(p), p).toBe(true);
    }
  });

  it('keeps reads and writes apart: a read list never holds a write permission', () => {
    for (const [scope, { read, write }] of Object.entries(SCOPE_PERMISSIONS)) {
      expect(read.filter(isWritePermission), scope).toEqual([]);
      expect(write.every(isWritePermission), scope).toBe(true);
    }
  });

  it('every write permission is a real permission', () => {
    for (const p of WRITE_PERMISSIONS) expect(valid.has(p), p).toBe(true);
  });

  it('a read-only permission set has no write access anywhere', () => {
    const readOnly = VALID_PERMISSIONS.filter((p) => !isWritePermission(p));
    for (const scope of FEATURE_SCOPES) expect(scopeHasWriteAccess(scope, readOnly)).toBe(false);
    expect(apiKeyAccessLevel(readOnly)).toBe('read');
  });

  it('one write permission in the scope is enough, one elsewhere is not', () => {
    expect(scopeHasWriteAccess('orders', ['operations:update'])).toBe(true);
    expect(scopeHasWriteAccess('orders', ['catalog:update'])).toBe(false);
    expect(scopeHasWriteAccess('destructive', ['operations:update'])).toBe(false);
  });
});

describe('buildApiKeyCatalogue (BE-KEY-10)', () => {
  const catalogue = buildApiKeyCatalogue('restaurant');

  it('lists every scope, destructive last and flagged', () => {
    expect(catalogue.scopes.map((s) => s.id)).toEqual([...FEATURE_SCOPES, 'destructive']);
    expect(catalogue.scopes.at(-1)).toMatchObject({
      id: 'destructive',
      destructive: true,
    });
    expect(catalogue.scopes.filter((s) => s.destructive)).toHaveLength(1);
  });

  it('labels every permission with an access flag', () => {
    expect(catalogue.permissions).toHaveLength(VALID_PERMISSIONS.length);
    for (const p of catalogue.permissions) {
      expect(p.label).not.toMatch(/[_:]/);
      expect(p.access).toBe(isWritePermission(p.id) ? 'write' : 'read');
    }
  });

  it('uses the business vocabulary for orders and menu', () => {
    expect(apiKeyScopeLabel('restaurant', 'orders')).toBe('Orders');
    expect(apiKeyScopeLabel('restaurant', 'cash-drawer')).toBe('Cash drawer');
    expect(catalogue.permissions.find((p) => p.id === 'catalog:read')?.resourceLabel).toBe('Menu');
  });

  it('carries the server limits', () => {
    expect(catalogue).toMatchObject({
      limit: API_KEY_LIMIT,
      maxExpiryDays: API_KEY_MAX_EXPIRY_DAYS,
    });
    expect(API_KEY_LIMIT).toBe(5);
    expect(API_KEY_MAX_EXPIRY_DAYS).toBe(365);
  });
});
