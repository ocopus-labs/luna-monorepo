import {
  dateKey,
  formatDate,
  formatRelative,
  zonedDayStart,
  type ApiKeyActivityItem,
  type ApiKeyRow,
} from '@ocopus/client-core';
import { ApiError, toPresentedError } from '@ocopus/client-core';
import type { ApiKeyCatalogue } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';

/**
 * Words for the API-keys page (ai-assistant-api-keys brief §5.12–5.16): the
 * access summary, expiry, inactive reasons, activity sentences, MCP config
 * snippets and the create form's templates. Pure, so each is unit-tested.
 */

const DAY_MS = 86_400_000;

export type Tone = 'muted' | 'warning' | 'destructive';

/** "Read only · Orders, Menu" / "Read and write · 6 areas". */
export function accessSummary(
  key: Pick<ApiKeyRow, 'access' | 'scopes'>,
  scopeLabel: (id: string) => string,
): string {
  const areas = key.scopes.filter((s) => s !== 'destructive');
  const level = key.access === 'write' ? m.settings_keys_read_write() : m.settings_keys_read_only();
  if (areas.length === 0) return level;
  if (areas.length <= 2) return `${level} · ${areas.map(scopeLabel).join(', ')}`;
  return m.settings_keys_access_areas({ level, count: areas.length });
}

/** "in 82 days" (warning under 7), "Expired" (destructive), "No expiry". */
export function expiryText(
  expiresAt: string | null,
  now = Date.now(),
): { text: string; tone: Tone } {
  if (!expiresAt) return { text: m.settings_keys_no_expiry(), tone: 'warning' };
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return { text: m.settings_keys_expired(), tone: 'destructive' };
  const days = Math.ceil(ms / DAY_MS);
  if (days <= 1) return { text: m.common_today(), tone: 'warning' };
  return { text: m.settings_keys_in_days({ days }), tone: days < 7 ? 'warning' : 'muted' };
}

export function lastUsedText(lastUsedAt: string | null, now = Date.now()): string {
  return lastUsedAt ? formatRelative(lastUsedAt, now) : m.settings_keys_never();
}

/** Why a key stopped, as one line (AI-FR-39). */
export function inactiveText(key: ApiKeyRow, timeZone: string): string {
  const day = (v: string | null) => (v ? formatDate(v, { timeZone }) : null);
  switch (key.inactiveReason) {
    case 'revoked': {
      const date = day(key.revokedAt);
      const name = key.revokedByName;
      if (name) {
        return date
          ? m.settings_keys_revoked_by_on({ name, date })
          : m.settings_keys_revoked_by({ name });
      }
      return date ? m.settings_keys_revoked_on({ date }) : m.settings_keys_revoked();
    }
    case 'rotated': {
      const date = day(key.revokedAt);
      return date ? m.settings_keys_rotated_on({ date }) : m.settings_keys_rotated();
    }
    case 'expired': {
      const date = day(key.expiresAt);
      return date ? m.settings_keys_expired_on({ date }) : m.settings_keys_expired();
    }
    case 'minter_removed':
      return m.settings_keys_minter_removed();
    case 'plan':
      return m.settings_keys_plan_removed();
    case 'business_status':
      return m.settings_keys_suspended();
    default:
      return m.settings_keys_inactive();
  }
}

/** Revoked and rotated keys can't come back; the rest can still be revoked. */
export function canRevokeInactive(key: ApiKeyRow): boolean {
  return (
    key.inactiveReason === 'minter_removed' ||
    key.inactiveReason === 'plan' ||
    key.inactiveReason === 'business_status'
  );
}

/** "Asha created Tally sync" for the activity list. */
export function activitySentence(item: ApiKeyActivityItem): string {
  const who = item.actorName;
  const what = item.keyName ? `“${item.keyName}”` : m.settings_keys_a_key();
  switch (item.action) {
    case 'created':
      return who
        ? m.settings_keys_act_created({ who, what })
        : m.settings_keys_act_someone_created({ what });
    case 'rotated':
      return who
        ? m.settings_keys_act_rotated({ who, what })
        : m.settings_keys_act_someone_rotated({ what });
    case 'revoked':
      return who
        ? m.settings_keys_act_revoked({ who, what })
        : m.settings_keys_act_someone_revoked({ what });
    case 'expiry_set':
      return who
        ? m.settings_keys_act_expiry_set({ who, what })
        : m.settings_keys_act_someone_expiry_set({ what });
    default:
      return who
        ? m.settings_keys_act_changed({ who, what })
        : m.settings_keys_act_someone_changed({ what });
  }
}

// ── Expiry picker (D13) ──────────────────────────────────────────────────

export type ExpiryChoice = '30' | '90' | '365' | 'custom';

/** Labels read the UI language when read (getters), so the list itself can stay a constant. */
export const EXPIRY_OPTIONS: readonly { value: ExpiryChoice; label: string }[] = [
  {
    value: '30',
    get label() {
      return m.settings_keys_days({ count: 30 });
    },
  },
  {
    value: '90',
    get label() {
      return m.settings_keys_days({ count: 90 });
    },
  },
  {
    value: '365',
    get label() {
      return m.settings_keys_one_year();
    },
  },
  {
    value: 'custom',
    get label() {
      return m.settings_keys_custom_date();
    },
  },
];

/** The first and last day a custom expiry may fall on, as business-zone keys. */
export function customExpiryBounds(
  timeZone: string,
  maxDays: number,
  now = Date.now(),
): { min: string; max: string } {
  return {
    min: dateKey(now + DAY_MS, { timeZone }),
    max: dateKey(now + maxDays * DAY_MS, { timeZone }),
  };
}

/**
 * The instant a choice resolves to. A custom date means "works through that
 * day" in the business timezone, so it ends at the next day's midnight there.
 * Null when the custom date is missing or out of bounds.
 */
export function expiryInstant(
  choice: ExpiryChoice,
  customKey: string,
  timeZone: string,
  maxDays: number,
  now = Date.now(),
): string | null {
  if (choice !== 'custom') return new Date(now + Number(choice) * DAY_MS).toISOString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(customKey)) return null;
  const { min, max } = customExpiryBounds(timeZone, maxDays, now);
  if (customKey < min || customKey > max) return null;
  const [y, m, d] = customKey.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  const end = zonedDayStart(next, timeZone);
  // The server allows a year plus a day; never send past what it accepts.
  const cap = now + (maxDays + 1) * DAY_MS;
  return new Date(Math.min(new Date(end).getTime(), cap)).toISOString();
}

// ── Templates (D14) ──────────────────────────────────────────────────────

export type AccessTemplate = 'read' | 'write' | 'custom';

/**
 * The permissions a template gives the chosen areas, within what the caller
 * may grant. Never includes `destructive`: that is a separate checkbox.
 */
export function templatePermissions(
  template: Exclude<AccessTemplate, 'custom'>,
  areas: readonly string[],
  catalogue: ApiKeyCatalogue,
  grantable: readonly string[],
): string[] {
  const allowed = new Set(grantable);
  const out = new Set<string>();
  for (const id of areas) {
    const scope = catalogue.scopes.find((s) => s.id === id);
    if (!scope || scope.destructive) continue;
    const perms = template === 'read' ? scope.read : [...scope.read, ...scope.write];
    for (const p of perms) if (allowed.has(p)) out.add(p);
  }
  return [...out];
}

/** An area with nothing to grant under this template (e.g. read only, write-only area). */
export function areaEmptyUnder(
  template: Exclude<AccessTemplate, 'custom'>,
  area: string,
  catalogue: ApiKeyCatalogue,
  grantable: readonly string[],
): boolean {
  return templatePermissions(template, [area], catalogue, grantable).length === 0;
}

// ── MCP snippets ─────────────────────────────────────────────────────────

export type McpClient = 'claude' | 'cursor' | 'other';

export const MCP_CLIENTS: readonly { value: McpClient; label: string }[] = [
  { value: 'claude', label: 'Claude Desktop' },
  { value: 'cursor', label: 'Cursor' },
  {
    value: 'other',
    get label() {
      return m.settings_keys_client_other();
    },
  },
];

export const KEY_PLACEHOLDER = '<YOUR_KEY>';

/**
 * A config snippet for the client. `key` is the real key only inside the
 * reveal dialog while "Show" is on; everywhere else it is the placeholder.
 */
export function mcpSnippet(
  client: McpClient,
  url: string,
  key = KEY_PLACEHOLDER,
  name = 'luna',
): string {
  const auth = `Bearer ${key}`;
  if (client === 'claude') {
    return JSON.stringify(
      {
        mcpServers: {
          [name]: {
            command: 'npx',
            args: ['-y', 'mcp-remote', url, '--header', `Authorization:${auth}`],
          },
        },
      },
      null,
      2,
    );
  }
  if (client === 'cursor') {
    return JSON.stringify(
      { mcpServers: { [name]: { url, headers: { Authorization: auth } } } },
      null,
      2,
    );
  }
  return [`URL: ${url}`, 'Transport: Streamable HTTP', `Header: Authorization: ${auth}`].join('\n');
}

/** A short, stable server name for a business ("masala-junction"). */
export function mcpServerName(slug: string): string {
  const clean = slug
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-');
  return clean.replace(/^-|-$/g, '') || 'luna';
}

// ── Refusals (BE-KEY-03, §5.13) ─────────────────────────────────────────

export interface Refusal {
  /** Where to show it: next to the expiry, or above the form footer. */
  readonly at: 'expiry' | 'form';
  readonly message: string;
  /** `limit` → the cap was hit (create stays off until a key is revoked). */
  readonly kind: 'limit' | 'grant' | 'expiry' | 'plan' | 'role' | 'other';
}

function detailsOf(error: ApiError): Record<string, unknown> {
  return error.details && typeof error.details === 'object' && !Array.isArray(error.details)
    ? (error.details as Record<string, unknown>)
    : {};
}

/** A create/rotate refusal by code, in the page's words. */
export function refusalOf(
  error: unknown,
  labelOf: (id: string) => string,
  fallbackLimit: number,
): Refusal {
  if (!(error instanceof ApiError)) {
    return { at: 'form', kind: 'other', message: m.settings_keys_err_generic() };
  }
  const d = detailsOf(error);
  switch (error.code) {
    case 'API_KEY_LIMIT_REACHED': {
      const limit = typeof d.limit === 'number' ? d.limit : fallbackLimit;
      return {
        at: 'form',
        kind: 'limit',
        message: m.settings_keys_err_limit({ limit }),
      };
    }
    case 'API_KEY_SCOPE_NOT_GRANTABLE': {
      const refused = Array.isArray(d.refused)
        ? d.refused.filter((x): x is string => typeof x === 'string')
        : [];
      return {
        at: 'form',
        kind: 'grant',
        message: refused.length
          ? m.settings_keys_err_grant_list({ list: refused.map(labelOf).join(', ') })
          : m.settings_keys_err_grant(),
      };
    }
    case 'API_KEY_EXPIRY_INVALID':
      return {
        at: 'expiry',
        kind: 'expiry',
        message:
          d.reason === 'too_far'
            ? m.settings_keys_err_too_far()
            : d.reason === 'later_than_current'
              ? m.settings_keys_err_later()
              : m.settings_keys_err_future(),
      };
    case 'PLAN_FEATURE_REQUIRED':
    case 'FEATURE_NOT_IN_PLAN':
      return { at: 'form', kind: 'plan', message: m.settings_keys_err_plan() };
    case 'ROLE_REQUIRED':
      return {
        at: 'form',
        kind: 'role',
        message: m.settings_api_keys_role_only(),
      };
    default:
      return { at: 'form', kind: 'other', message: toPresentedError(error).message };
  }
}

/** "Orders: View" / "Destructive actions" for a refused scope or permission. */
export function grantLabel(catalogue: ApiKeyCatalogue, id: string): string {
  const scope = catalogue.scopes.find((s) => s.id === id);
  if (scope) return scope.label;
  const perm = catalogue.permissions.find((p) => p.id === id);
  return perm ? `${perm.resourceLabel}: ${perm.label.toLowerCase()}` : id;
}
