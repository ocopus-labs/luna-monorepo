/**
 * Assistant wire types (agent contract v1.7, `docs/contracts/agent-api.md`)
 * and their parsers. The agent routes return untyped bodies in the OpenAPI
 * export, so every response is read through a parser here: unknown fields are
 * ignored, unknown part types are kept but never rendered as anything they
 * are not.
 */

import { FEATURE_TIERS, type FeatureTier } from '@ocopus/domain';

export type { FeatureTier };

export interface AgentConsent {
  required: boolean;
  version: string;
  providers: string[];
  acknowledgedAt: string | null;
}

export interface AgentProvider {
  slug: string;
  label: string;
}

export interface AgentLocale {
  currency: string;
  timezone: string;
}

export type AgentStatus =
  | {
      ready: true;
      toolCount: number;
      providers: AgentProvider[];
      defaultProviderSlug: string;
      locale: AgentLocale;
      quota: { messagesUsed: number; messagesLimit: number | null } | null;
      writes: 'allowed' | 'grace_readonly';
      planTier: FeatureTier;
      canManage: boolean;
      consent: AgentConsent;
    }
  | { ready: false; code: string; message: string; canManage: boolean };

export interface AgentSession {
  id: string;
  title: string | null;
  pinned: boolean;
  archived: boolean;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
}

export interface AgentMessageUsage {
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  modelId: string;
}

/** A part as the AI SDK UIMessage carries it; only the fields we read are typed. */
export interface AgentPart {
  type: string;
  [key: string]: unknown;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: AgentPart[];
  createdAt: string | null;
  feedback?: 'up' | 'down';
  usage?: AgentMessageUsage;
}

export interface SessionPage {
  session: AgentSession;
  messages: AgentMessage[];
  prevCursor: string | null;
}

export interface SessionList {
  sessions: AgentSession[];
  nextCursor: string | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

function parseConsent(raw: unknown): AgentConsent {
  const c = isRecord(raw) ? raw : {};
  return {
    // Fail closed: a status without a consent block asks.
    required: c.required !== false,
    version: str(c.version),
    providers: strings(c.providers),
    acknowledgedAt: typeof c.acknowledgedAt === 'string' ? c.acknowledgedAt : null,
  };
}

export function parseConsentResponse(raw: unknown): AgentConsent {
  const r = isRecord(raw) && isRecord(raw.consent) ? raw.consent : raw;
  return parseConsent(r);
}

export function parseAgentStatus(raw: unknown): AgentStatus {
  const s = isRecord(raw) ? raw : {};
  const canManage = s.canManage === true;
  if (s.ready !== true) {
    return { ready: false, code: str(s.code, 'UNKNOWN'), message: str(s.message), canManage };
  }
  const locale = isRecord(s.locale) ? s.locale : {};
  const quota = isRecord(s.quota) ? s.quota : null;
  const providers = Array.isArray(s.providers)
    ? s.providers.filter(isRecord).map((p) => ({ slug: str(p.slug), label: str(p.label, str(p.slug)) }))
    : [];
  const tier = str(s.planTier);
  return {
    ready: true,
    toolCount: num(s.toolCount),
    providers,
    defaultProviderSlug: str(s.defaultProviderSlug, providers[0]?.slug ?? ''),
    locale: { currency: str(locale.currency), timezone: str(locale.timezone) },
    quota: quota
      ? {
          messagesUsed: num(quota.messagesUsed),
          messagesLimit: typeof quota.messagesLimit === 'number' ? quota.messagesLimit : null,
        }
      : null,
    writes: s.writes === 'grace_readonly' ? 'grace_readonly' : 'allowed',
    planTier: (FEATURE_TIERS as readonly string[]).includes(tier) ? (tier as FeatureTier) : 'FREE',
    canManage,
    consent: parseConsent(s.consent),
  };
}

export function parseAgentSession(raw: unknown): AgentSession | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  return {
    id: raw.id,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : null,
    pinned: raw.pinned === true,
    archived: raw.archived === true,
    messageCount: num(raw.messageCount),
    lastMessageAt: str(raw.lastMessageAt, str(raw.createdAt)),
    createdAt: str(raw.createdAt),
  };
}

export function parseSessionList(raw: unknown): SessionList {
  const r = isRecord(raw) ? raw : {};
  const list = Array.isArray(r.sessions) ? r.sessions : [];
  return {
    sessions: list.map(parseAgentSession).filter((s): s is AgentSession => s !== null),
    nextCursor: typeof r.nextCursor === 'string' ? r.nextCursor : null,
  };
}

export function parseAgentMessage(raw: unknown): AgentMessage | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null;
  const role = raw.role === 'user' ? 'user' : raw.role === 'assistant' ? 'assistant' : null;
  if (!role) return null;
  const usage = isRecord(raw.usage) ? raw.usage : null;
  return {
    id: raw.id,
    role,
    parts: Array.isArray(raw.parts)
      ? raw.parts.filter(isRecord).filter((p): p is AgentPart => typeof p.type === 'string')
      : [],
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    ...(raw.feedback === 'up' || raw.feedback === 'down' ? { feedback: raw.feedback } : {}),
    ...(usage
      ? {
          usage: {
            promptTokens: num(usage.promptTokens),
            completionTokens: num(usage.completionTokens),
            latencyMs: num(usage.latencyMs),
            modelId: str(usage.modelId),
          },
        }
      : {}),
  };
}

export function parseSessionPage(raw: unknown): SessionPage {
  const r = isRecord(raw) ? raw : {};
  const session = parseAgentSession(r.session);
  if (!session) throw new TypeError('Session response without a session');
  return {
    session,
    messages: (Array.isArray(r.messages) ? r.messages : [])
      .map(parseAgentMessage)
      .filter((m): m is AgentMessage => m !== null),
    prevCursor: typeof r.prevCursor === 'string' ? r.prevCursor : null,
  };
}
