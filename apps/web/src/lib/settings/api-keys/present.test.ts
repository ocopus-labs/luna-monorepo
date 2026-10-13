import { describe, expect, it } from 'vitest';
import { buildApiKeyCatalogue } from '@ocopus/domain/browser';
import { ApiError, type ApiKeyRow } from '@ocopus/client-core';
import {
  KEY_PLACEHOLDER,
  accessSummary,
  activitySentence,
  areaEmptyUnder,
  canRevokeInactive,
  customExpiryBounds,
  expiryInstant,
  expiryText,
  grantLabel,
  refusalOf,
  inactiveText,
  mcpServerName,
  mcpSnippet,
  templatePermissions,
} from './present';

const NOW = Date.parse('2026-10-11T06:00:00.000Z');
const DAY = 86_400_000;
const TZ = 'Asia/Kolkata';
const catalogue = buildApiKeyCatalogue('restaurant');
const label = (id: string) => catalogue.scopes.find((s) => s.id === id)?.label ?? id;

const key = (over: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
  id: 'k',
  name: 'Tally',
  keyPrefix: 'pos_k_ab12cd34',
  scopes: ['orders'],
  permissions: ['operations:read'],
  access: 'read',
  destructive: false,
  lastUsedAt: null,
  lastUsedIp: null,
  expiresAt: null,
  isActive: false,
  inactiveReason: null,
  revokedAt: null,
  revokedByName: null,
  createdAt: null,
  userId: 'u',
  userName: 'Asha',
  userEmail: null,
  ...over,
});

describe('accessSummary', () => {
  it('names up to two areas, then counts', () => {
    expect(accessSummary(key({ scopes: ['orders', 'menu'] }), label)).toBe(
      'Read only · Orders, Menu',
    );
    expect(
      accessSummary(
        key({ access: 'write', scopes: ['orders', 'menu', 'tables', 'destructive'] }),
        label,
      ),
    ).toBe('Read and write · 3 areas');
  });
});

describe('expiryText', () => {
  it('counts days, warns under a week, and flags expired and missing', () => {
    expect(expiryText(new Date(NOW + 82 * DAY).toISOString(), NOW)).toEqual({
      text: 'in 82 days',
      tone: 'muted',
    });
    expect(expiryText(new Date(NOW + 3 * DAY).toISOString(), NOW).tone).toBe('warning');
    expect(expiryText(new Date(NOW - 1).toISOString(), NOW)).toEqual({
      text: 'Expired',
      tone: 'destructive',
    });
    expect(expiryText(null, NOW)).toEqual({ text: 'No expiry', tone: 'warning' });
  });
});

describe('inactiveText', () => {
  it('says who revoked it and when', () => {
    expect(
      inactiveText(
        key({
          inactiveReason: 'revoked',
          revokedByName: 'Ravi',
          revokedAt: '2026-10-05T06:00:00.000Z',
        }),
        TZ,
      ),
    ).toBe('Revoked by Ravi on 5 Oct 2026');
  });

  it('has a sentence for every reason and a fallback', () => {
    for (const reason of [
      'rotated',
      'expired',
      'minter_removed',
      'plan',
      'business_status',
    ] as const) {
      expect(inactiveText(key({ inactiveReason: reason }), TZ)).not.toBe('Inactive');
    }
    expect(inactiveText(key(), TZ)).toBe('Inactive');
  });

  it('only reversible reasons can still be revoked', () => {
    expect(canRevokeInactive(key({ inactiveReason: 'plan' }))).toBe(true);
    expect(canRevokeInactive(key({ inactiveReason: 'revoked' }))).toBe(false);
    expect(canRevokeInactive(key({ inactiveReason: 'expired' }))).toBe(false);
  });
});

describe('activitySentence', () => {
  it('reads as a sentence', () => {
    expect(
      activitySentence({
        id: 'a',
        action: 'rotated',
        keyId: 'k',
        keyName: 'Tally',
        keyPrefix: null,
        actorName: 'Asha',
        at: '',
      }),
    ).toBe('Asha rotated “Tally”');
  });
});

describe('expiry picker (D13)', () => {
  it('presets resolve from now', () => {
    expect(expiryInstant('90', '', TZ, 365, NOW)).toBe(new Date(NOW + 90 * DAY).toISOString());
  });

  it('a custom date works through that day in the business zone', () => {
    // 1 Nov 2026 in Kolkata ends at 2 Nov 00:00 IST = 1 Nov 18:30 UTC.
    expect(expiryInstant('custom', '2026-11-01', TZ, 365, NOW)).toBe('2026-11-01T18:30:00.000Z');
  });

  it('refuses a missing, past or too-far custom date', () => {
    const { min, max } = customExpiryBounds(TZ, 365, NOW);
    expect(min).toBe('2026-10-12');
    expect(max).toBe('2027-10-11');
    expect(expiryInstant('custom', '', TZ, 365, NOW)).toBeNull();
    expect(expiryInstant('custom', '2026-10-11', TZ, 365, NOW)).toBeNull();
    expect(expiryInstant('custom', '2027-10-12', TZ, 365, NOW)).toBeNull();
  });

  it('the last allowed day never exceeds what the server accepts', () => {
    const at = expiryInstant('custom', '2027-10-11', TZ, 365, NOW)!;
    expect(new Date(at).getTime()).toBeLessThanOrEqual(NOW + 366 * DAY);
  });
});

describe('templates (D14)', () => {
  const grantable = catalogue.permissions.map((p) => p.id);

  it('read only gives read permissions only, never destructive', () => {
    const perms = templatePermissions(
      'read',
      ['orders', 'menu', 'destructive'],
      catalogue,
      grantable,
    );
    expect(perms).toEqual(expect.arrayContaining(['operations:read', 'catalog:read']));
    expect(
      perms.some((p) => catalogue.permissions.find((c) => c.id === p)?.access === 'write'),
    ).toBe(false);
  });

  it('read and write adds the write permissions', () => {
    expect(templatePermissions('write', ['orders'], catalogue, grantable)).toContain(
      'operations:update',
    );
  });

  it('stays within what the caller may grant', () => {
    expect(templatePermissions('write', ['orders'], catalogue, ['operations:read'])).toEqual([
      'operations:read',
    ]);
  });

  it('a write-only area is empty under read only', () => {
    expect(areaEmptyUnder('read', 'campaigns', catalogue, grantable)).toBe(true);
    expect(areaEmptyUnder('write', 'campaigns', catalogue, grantable)).toBe(false);
  });
});

describe('mcpSnippet', () => {
  const url = 'https://api.example.test/api/v1/mcp';

  it('uses the placeholder unless given the key', () => {
    for (const client of ['claude', 'cursor', 'other'] as const) {
      const s = mcpSnippet(client, url);
      expect(s).toContain(KEY_PLACEHOLDER);
      expect(s).toContain(url);
    }
    expect(mcpSnippet('cursor', url, 'pos_k_real')).toContain('Bearer pos_k_real');
  });

  it('client JSON parses', () => {
    expect(() => JSON.parse(mcpSnippet('claude', url))).not.toThrow();
    expect(JSON.parse(mcpSnippet('cursor', url, 'k', 'masala')).mcpServers.masala.url).toBe(url);
  });

  it('server names are tidy', () => {
    expect(mcpServerName('Masala Junction!')).toBe('masala-junction');
    expect(mcpServerName('---')).toBe('ocopus');
  });
});

describe('refusalOf (BE-KEY-03)', () => {
  const labelOf = (id: string) => grantLabel(catalogue, id);
  const err = (code: string, details?: unknown, status = 400) =>
    new ApiError({ status, code, message: 'server text', details });

  it('the cap uses the server limit', () => {
    expect(refusalOf(err('API_KEY_LIMIT_REACHED', { limit: 5 }, 409), labelOf, 9)).toMatchObject({
      kind: 'limit',
      message: 'This business already has 5 active keys. Revoke one first.',
    });
  });

  it('the ceiling names what was refused, in labels', () => {
    expect(
      refusalOf(
        err('API_KEY_SCOPE_NOT_GRANTABLE', { refused: ['destructive', 'billing:refund'] }),
        labelOf,
        5,
      ).message,
    ).toBe('You can’t grant: Destructive actions, Payments: refund.');
  });

  it('expiry refusals land on the expiry field', () => {
    expect(
      refusalOf(err('API_KEY_EXPIRY_INVALID', { reason: 'too_far' }), labelOf, 5),
    ).toMatchObject({
      at: 'expiry',
      message: 'Choose a date within a year.',
    });
  });

  it('plan and role refusals have their own copy', () => {
    expect(refusalOf(err('PLAN_FEATURE_REQUIRED', undefined, 403), labelOf, 5).kind).toBe('plan');
    expect(refusalOf(err('ROLE_REQUIRED', undefined, 403), labelOf, 5).message).toBe(
      'API keys are managed by the owner and managers.',
    );
  });

  it('anything else keeps the server message', () => {
    expect(refusalOf(err('SOMETHING'), labelOf, 5).message).toBe('server text');
    expect(refusalOf(new Error('x'), labelOf, 5).kind).toBe('other');
  });
});
