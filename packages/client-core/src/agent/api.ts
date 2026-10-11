import { toApiError, unwrap } from '@ocopus/contract';
import { apiUrl, type PolicyClient } from '../http/clients';
import {
  parseAgentSession,
  parseAgentStatus,
  parseConsentResponse,
  parseSessionList,
  parseSessionPage,
  type AgentConsent,
  type AgentSession,
  type AgentStatus,
  type SessionList,
  type SessionPage,
} from './model';

/**
 * Typed calls for the assistant (agent contract v1.7). Every read is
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
} as const;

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
 * and providers the status named. A plain fetch until the contract export
 * carries the route.
 */
export async function acknowledgeAgentConsent(
  http: AgentHttp,
  businessId: string,
  consent: { version: string; providers: string[] },
): Promise<AgentConsent> {
  const doFetch = http.fetch ?? globalThis.fetch.bind(globalThis);
  const response = await doFetch(
    apiUrl(http.baseUrl, `/api/v1/business/${encodeURIComponent(businessId)}/agent/consent`),
    {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: consent.version, providers: consent.providers }),
    },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw toApiError(response, body);
  return parseConsentResponse(body);
}
