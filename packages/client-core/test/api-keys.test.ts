import { describe, expect, it } from 'vitest';
import {
  mcpEndpointUrl,
  parseApiKeyActivity,
  parseApiKeyCatalogue,
  parseApiKeyList,
} from '../src';

/** API keys wire shapes (ai-assistant-api-keys brief BE-KEY-02/03/10/12). */

const row = (over: Record<string, unknown> = {}) => ({
  id: 'k-1',
  name: 'Tally sync',
  keyPrefix: 'pos_k_ab12cd34',
  scopes: ['orders'],
  permissions: ['operations:read'],
  access: 'read',
  destructive: false,
  lastUsedAt: null,
  lastUsedIp: null,
  expiresAt: '2027-01-01T00:00:00.000Z',
  createdAt: '2026-10-01T00:00:00.000Z',
  isActive: true,
  inactiveReason: null,
  revokedAt: null,
  revokedBy: null,
  userId: 'u-1',
  user: { id: 'u-1', name: 'Asha', email: 'asha@x.test' },
  ...over,
});

describe('parseApiKeyList', () => {
  it('reads keys, the server limit and the usable count', () => {
    const list = parseApiKeyList({ keys: [row()], limit: 5, activeCount: 3 });
    expect(list.limit).toBe(5);
    expect(list.activeCount).toBe(3);
    expect(list.keys[0]).toMatchObject({
      id: 'k-1',
      keyPrefix: 'pos_k_ab12cd34',
      isActive: true,
      inactiveReason: null,
      userName: 'Asha',
    });
  });

  it('carries the reason and who revoked it', () => {
    const [k] = parseApiKeyList({
      keys: [
        row({
          isActive: false,
          inactiveReason: 'revoked',
          revokedAt: '2026-10-05T00:00:00.000Z',
          revokedBy: { id: 'u-2', name: 'Ravi' },
        }),
      ],
    }).keys;
    expect(k).toMatchObject({ isActive: false, inactiveReason: 'revoked', revokedByName: 'Ravi' });
  });

  it('an unknown reason still reads as inactive', () => {
    const [k] = parseApiKeyList({ keys: [row({ isActive: false, inactiveReason: 'weird' })] }).keys;
    expect(k).toMatchObject({ isActive: false, inactiveReason: null });
  });

  it('a reason marks a key inactive even if isActive is stale', () => {
    const [k] = parseApiKeyList({ keys: [row({ inactiveReason: 'expired' })] }).keys;
    expect(k?.isActive).toBe(false);
  });

  it('flags write and destructive access', () => {
    const [k] = parseApiKeyList({
      keys: [row({ access: 'write', scopes: ['orders', 'destructive'] })],
    }).keys;
    expect(k).toMatchObject({ access: 'write', destructive: true });
  });

  it('still parses a bare array with a fallback limit', () => {
    const list = parseApiKeyList([row(), row({ id: 'k-2', isActive: false })]);
    expect(list).toMatchObject({ limit: 5, activeCount: 1 });
  });
});

describe('parseApiKeyActivity', () => {
  it('maps lifecycle rows and drops malformed ones', () => {
    const items = parseApiKeyActivity({
      items: [
        {
          id: 'a-1',
          action: 'api_key.rotated',
          keyId: 'k-1',
          keyName: 'Tally sync',
          keyPrefix: 'pos_k_ab12cd34',
          actor: { id: 'u-1', name: 'Asha' },
          createdAt: '2026-10-05T10:00:00.000Z',
        },
        { id: 'a-2', action: 'api_key.created' },
        { id: 'a-3', action: 'something.else', createdAt: '2026-10-05T10:00:00.000Z' },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ action: 'rotated', actorName: 'Asha', keyName: 'Tally sync' });
    expect(items[1]?.action).toBe('other');
  });
});

describe('parseApiKeyCatalogue', () => {
  it('falls back to the domain table on a bad response', () => {
    const c = parseApiKeyCatalogue(null);
    expect(c.limit).toBe(5);
    expect(c.scopes.some((s) => s.id === 'destructive' && s.destructive)).toBe(true);
    expect(c.permissions.length).toBeGreaterThan(20);
  });

  it('uses the server labels when present', () => {
    const c = parseApiKeyCatalogue({
      scopes: [
        {
          id: 'orders',
          label: 'Appointments',
          feature: null,
          destructive: false,
          read: [],
          write: [],
        },
      ],
      permissions: [
        {
          id: 'operations:read',
          label: 'View',
          resource: 'operations',
          resourceLabel: 'Appointments',
          access: 'read',
        },
      ],
      limit: 7,
      defaultExpiryDays: 90,
      maxExpiryDays: 365,
    });
    expect(c.scopes[0]?.label).toBe('Appointments');
    expect(c.limit).toBe(7);
  });
});

describe('mcpEndpointUrl', () => {
  it('sits under the API prefix', () => {
    expect(mcpEndpointUrl('https://api.example.test/')).toBe('https://api.example.test/api/v1/mcp');
  });
});
