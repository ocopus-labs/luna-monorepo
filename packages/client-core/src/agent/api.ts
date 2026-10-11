import { unwrap } from '@ocopus/contract';
import { apiUrl, type PolicyClient } from '../http/clients';
import {
  parseAgentSession,
  parseAgentSettings,
  parseAgentStatus,
  parseAgentUsage,
  parseConsentResponse,
  parseSessionList,
  parseSessionPage,
  type AgentConsent,
  type AgentSession,
  type AgentSettings,
  type AgentStatus,
  type AgentUsage,
  type SessionList,
  type SessionPage,
} from './model';

/**
 * Typed calls for the assistant (agent contract v1.8). Every read is
 * uncached (AI-FR-02, AI-FR-08): the queries that hold them use
 * `staleTime: 0`, and the service worker, when one lands, must treat
 * `/agent/**` as NetworkOnly (AI-FR-29).
 */

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const session = (businessId: string, sessionId: string) => ({
  params: { path: { businessId, sessionId } },
});

/** Query keys of the assistant (`biz:<id>:agent-…`), dropped on business switch. */
export const agentKeys = {
  all: (businessId: string) => ['biz', businessId, 'agent'] as const,
  status: (businessId: string) => ['biz', businessId, 'agent', 'status'] as const,
  sessions: (businessId: string, q: string, archived: boolean) =>
    ['biz', businessId, 'agent', 'sessions', { q, archived }] as const,
  usage: (businessId: string, scope: 'me' | 'business', from: string, to: string) =>
    ['biz', businessId, 'agent', 'usage', { scope, from, to }] as const,
  settings: (businessId: string) => ['biz', businessId, 'agent', 'settings'] as const,
} as const;

/** `GET /usage` (v1.8): the caller's own, or the business's for owners. No money. */
export async function fetchAgentUsage(
  client: PolicyClient,
  businessId: string,
  query: { scope?: 'me' | 'business'; from?: string; to?: string } = {},
): Promise<AgentUsage> {
  return parseAgentUsage(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/agent/usage', {
        params: {
          path: { businessId },
          query: {
            ...(query.scope ? { scope: query.scope } : {}),
            ...(query.from ? { from: query.from } : {}),
            ...(query.to ? { to: query.to } : {}),
          },
        },
      }),
    ),
  );
}

/** `GET /settings` (owners, v1.8): Features › Assistant. */
export async function fetchAgentSettings(
  client: PolicyClient,
  businessId: string,
): Promise<AgentSettings> {
  return parseAgentSettings(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/agent/settings', biz(businessId))),
  );
}

export interface AgentSettingsPatch {
  dailyLimitPerPerson?: number | null;
  roles?: ('manager' | 'staff')[];
  disabledProviders?: string[];
  /** The `version` the form loaded; stale = 409 SETTINGS_CONFLICT. */
  expectedVersion?: number;
}

export async function updateAgentSettings(
  client: PolicyClient,
  businessId: string,
  patch: AgentSettingsPatch,
): Promise<AgentSettings> {
  return parseAgentSettings(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/agent/settings', {
        ...biz(businessId),
        body: patch,
      }),
    ),
  );
}

export async function fetchAgentStatus(client: PolicyClient, businessId: string): Promise<AgentStatus> {
  return parseAgentStatus(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/agent/status', biz(businessId))),
  );
}

export async function listAgentSessions(
  client: PolicyClient,
  businessId: string,
  query: { q?: string; archived?: boolean; cursor?: string; limit?: number } = {},
): Promise<SessionList> {
  return parseSessionList(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/agent/sessions', {
        params: {
          path: { businessId },
          query: {
            ...(query.q ? { q: query.q } : {}),
            ...(query.archived ? { archived: true } : {}),
            ...(query.cursor ? { cursor: query.cursor } : {}),
            limit: query.limit ?? 30,
          },
        },
      }),
    ),
  );
}

export async function createAgentSession(
  client: PolicyClient,
  businessId: string,
  title?: string,
): Promise<AgentSession> {
  const s = parseAgentSession(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/agent/sessions', {
        ...biz(businessId),
        body: title ? { title } : {},
      }),
    ),
  );
  if (!s) throw new TypeError('Create session returned no session');
  return s;
}

export async function fetchAgentSession(
  client: PolicyClient,
  businessId: string,
  sessionId: string,
  before?: string,
): Promise<SessionPage> {
  return parseSessionPage(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/agent/sessions/{sessionId}', {
        params: {
          path: { businessId, sessionId },
          query: { limit: 50, ...(before ? { before } : {}) },
        },
      }),
    ),
  );
}

export async function updateAgentSession(
  client: PolicyClient,
  businessId: string,
  sessionId: string,
  patch: { title?: string; pinned?: boolean; archived?: boolean },
): Promise<AgentSession> {
  const s = parseAgentSession(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/agent/sessions/{sessionId}', {
        ...session(businessId, sessionId),
        body: patch,
      }),
    ),
  );
  if (!s) throw new TypeError('Update session returned no session');
  return s;
}

export async function deleteAgentSession(
  client: PolicyClient,
  businessId: string,
  sessionId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/agent/sessions/{sessionId}', session(businessId, sessionId)),
  );
}

export async function branchAgentSession(
  client: PolicyClient,
  businessId: string,
  sessionId: string,
  messageId: string,
): Promise<AgentSession> {
  const s = parseAgentSession(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/agent/sessions/{sessionId}/branch', {
        ...session(businessId, sessionId),
        body: { messageId },
      }),
    ),
  );
  if (!s) throw new TypeError('Branch returned no session');
  return s;
}

export async function rateAgentMessage(
  client: PolicyClient,
  businessId: string,
  messageId: string,
  rating: 'up' | 'down',
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/agent/messages/{messageId}/feedback', {
      params: { path: { businessId, messageId } },
      body: { rating },
    }),
  );
}

export interface AgentHttp {
  /** API origin (`PUBLIC_API_BASE`; `''` = same origin). */
  baseUrl: string;
  fetch?: typeof fetch;
}

export function agentChatUrl(http: AgentHttp, businessId: string, sessionId: string): string {
  return apiUrl(
    http.baseUrl,
    `/api/v1/business/${encodeURIComponent(businessId)}/agent/sessions/${encodeURIComponent(sessionId)}/chat`,
  );
}

/**
 * Acknowledge the disclosure (v1.7 `POST /consent`) with exactly the version
 * and providers the status named; a changed list is `409
 * CONSENT_VERSION_MISMATCH`.
 */
export async function acknowledgeAgentConsent(
  client: PolicyClient,
  businessId: string,
  consent: { version: string; providers: string[] },
): Promise<AgentConsent> {
  return parseConsentResponse(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/agent/consent', {
        ...biz(businessId),
        body: { version: consent.version, providers: [...consent.providers] },
      }),
    ),
  );
}
