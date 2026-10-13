/**
 * Assistant wire types (agent contract v1.8, `docs/contracts/agent-api.md`)
 * and their parsers. The agent routes return untyped bodies in the OpenAPI
 * export, so every response is read through a parser here: unknown fields are
 * ignored, unknown part types are kept but never rendered as anything they
 * are not.
 */

import { FEATURE_TIERS, type FeatureTier } from '@ocopus/domain/browser';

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

/**
 * The allowance (contract v1.8 §2, BE-AI-05/06), already trimmed by the
 * server to what the caller's role may see: owners get counts, managers a
 * percentage, staff only the state and the reset date (D6). Never money.
 */
export type AllowanceState = 'ok' | 'warning' | 'exhausted';

export interface AgentBusinessQuota {
  state: AllowanceState;
  /** The period is a trial: it ends with the trial, not the month. */
  trial: boolean;
  periodStart: string;
  /** When the allowance resets. */
  periodEnd: string;
  warnAt: number;
  /** Owners and managers; null = unlimited. Absent for staff. */
  percent?: number | null;
  /** Owners only. */
  used?: number;
  /** Owners only; null = unlimited. */
  limit?: number | null;
  /** Owners only: pack and comp messages this period. */
  bonus?: number;
}

export interface AgentPersonQuota {
  used: number;
  limit: number;
  resetsAt: string;
}

export interface AgentQuota {
  business: AgentBusinessQuota;
  person: AgentPersonQuota | null;
}

export type AgentStatus =
  | {
      ready: true;
      toolCount: number;
      providers: AgentProvider[];
      defaultProviderSlug: string;
      locale: AgentLocale;
      /** Null only when the server sent no allowance block (fails open to "no meter"). */
      quota: AgentQuota | null;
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
const num = (v: unknown, fallback = 0) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];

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

export function parseAgentQuota(raw: unknown): AgentQuota | null {
  if (!isRecord(raw) || !isRecord(raw.business)) return null;
  const b = raw.business;
  const state: AllowanceState = b.state === 'warning' || b.state === 'exhausted' ? b.state : 'ok';
  const business: AgentBusinessQuota = {
    state,
    trial: b.trial === true,
    periodStart: str(b.periodStart),
    periodEnd: str(b.periodEnd),
    warnAt: num(b.warnAt, 0.8),
  };
  if ('percent' in b) business.percent = typeof b.percent === 'number' ? b.percent : null;
  if (typeof b.used === 'number') business.used = b.used;
  if ('limit' in b) business.limit = typeof b.limit === 'number' ? b.limit : null;
  if (typeof b.bonus === 'number') business.bonus = b.bonus;
  const p = isRecord(raw.person) ? raw.person : null;
  return {
    business,
    person:
      p && typeof p.limit === 'number'
        ? { used: num(p.used), limit: p.limit, resetsAt: str(p.resetsAt) }
        : null,
  };
}

export function parseAgentStatus(raw: unknown): AgentStatus {
  const s = isRecord(raw) ? raw : {};
  const canManage = s.canManage === true;
  if (s.ready !== true) {
    return { ready: false, code: str(s.code, 'UNKNOWN'), message: str(s.message), canManage };
  }
  const locale = isRecord(s.locale) ? s.locale : {};
  const providers = Array.isArray(s.providers)
    ? s.providers
        .filter(isRecord)
        .map((p) => ({ slug: str(p.slug), label: str(p.label, str(p.slug)) }))
    : [];
  const tier = str(s.planTier);
  return {
    ready: true,
    toolCount: num(s.toolCount),
    providers,
    defaultProviderSlug: str(s.defaultProviderSlug, providers[0]?.slug ?? ''),
    locale: { currency: str(locale.currency), timezone: str(locale.timezone) },
    quota: parseAgentQuota(s.quota),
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

// ==================== usage and settings (v1.8) ====================

export interface AgentUsageDay {
  /** Business-local `YYYY-MM-DD`. */
  date: string;
  messages: number;
  tokens: number;
}

/** `GET /usage`. `costMinor` is ignored on purpose: it is not a real cost yet (D12). */
export interface AgentUsage {
  scope: 'me' | 'business';
  from: string;
  to: string;
  totals: { messages: number; tokens: number; activePeople: number | null };
  daily: AgentUsageDay[];
  quota: AgentQuota | null;
}

export function parseAgentUsage(raw: unknown): AgentUsage {
  const r = isRecord(raw) ? raw : {};
  const totals = isRecord(r.totals) ? r.totals : {};
  return {
    scope: r.scope === 'business' ? 'business' : 'me',
    from: str(r.from),
    to: str(r.to),
    totals: {
      messages: num(totals.messages),
      tokens: num(totals.tokens),
      activePeople: typeof totals.activePeople === 'number' ? totals.activePeople : null,
    },
    daily: (Array.isArray(r.daily) ? r.daily : [])
      .filter(isRecord)
      .map((d) => ({ date: str(d.date), messages: num(d.messages), tokens: num(d.tokens) })),
    quota: parseAgentQuota(r.quota),
  };
}

export type AssistantOptionalRoleSlug = 'manager' | 'staff';

/** `GET /settings` (owners, v1.8). */
export interface AgentSettings {
  dailyLimitPerPerson: number | null;
  roles: AssistantOptionalRoleSlug[];
  disabledProviders: string[];
  version: number;
  providers: { slug: string; label: string; enabled: boolean }[];
  allowance: {
    limit: number | null;
    trial: boolean;
    planName: string;
    periodStart: string;
    periodEnd: string;
  };
  consent: { acknowledged: number; people: number };
}

export function parseAgentSettings(raw: unknown): AgentSettings {
  const r = isRecord(raw) ? raw : {};
  const allowance = isRecord(r.allowance) ? r.allowance : {};
  const consent = isRecord(r.consent) ? r.consent : {};
  return {
    dailyLimitPerPerson: typeof r.dailyLimitPerPerson === 'number' ? r.dailyLimitPerPerson : null,
    roles: strings(r.roles).filter(
      (x): x is AssistantOptionalRoleSlug => x === 'manager' || x === 'staff',
    ),
    disabledProviders: strings(r.disabledProviders),
    version: num(r.version),
    providers: (Array.isArray(r.providers) ? r.providers : []).filter(isRecord).map((p) => ({
      slug: str(p.slug),
      label: str(p.label, str(p.slug)),
      enabled: p.enabled !== false,
    })),
    allowance: {
      limit: typeof allowance.limit === 'number' ? allowance.limit : null,
      trial: allowance.trial === true,
      planName: str(allowance.planName),
      periodStart: str(allowance.periodStart),
      periodEnd: str(allowance.periodEnd),
    },
    consent: { acknowledged: num(consent.acknowledged), people: num(consent.people) },
  };
}
