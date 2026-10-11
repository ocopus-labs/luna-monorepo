/**
 * The assistant's data disclosure (brief §5.5, PRD 15 AI-FR-28, decisions
 * D10 and D18).
 *
 * DRAFT, PENDING LEGAL REVIEW. D10 (business and customer data leaving India
 * for third-party AI providers) is not signed off; this copy is the brief's
 * wording, not an approved notice. Bump `ASSISTANT_DISCLOSURE_VERSION` whenever
 * the wording changes: the API stores each acknowledgement against the version
 * and the provider list the person saw, and asks again when either changes.
 *
 * Lives here, next to its version, so the API (which records consent) and the
 * web (which shows the text on the assistant, Assistant usage and Features)
 * cannot drift apart.
 */

/** Current disclosure version. A new value re-asks every user once. */
export const ASSISTANT_DISCLOSURE_VERSION = "2026-10-11.2.draft";

/**
 * How long conversations are kept (brief §8.8, BE-AI-16, decision D11). The
 * API's retention job and the disclosure read the same numbers, so changing
 * them here changes the copy too and must bump the disclosure version.
 */
export const ASSISTANT_RETENTION = {
  /** A deleted conversation is purged this many days after deletion. */
  deletedDays: 30,
  /** A conversation with no new message for this many days is purged. */
  inactiveDays: 180,
} as const;

/** True while the copy below has not been through legal review. */
export const ASSISTANT_DISCLOSURE_IS_DRAFT = true;

export interface AssistantDisclosureCopy {
  heading: string;
  /** Paragraphs, in order. */
  body: string[];
  checkbox: string;
  action: string;
  linkLabel: string;
}

/**
 * Join provider labels for a sentence: "Groq", "Groq and Cerebras",
 * "Groq, Cerebras and OpenRouter".
 */
export function joinProviderLabels(labels: readonly string[]): string {
  const clean = labels.map((l) => l.trim()).filter(Boolean);
  if (clean.length === 0) return "our AI providers";
  if (clean.length === 1) return clean[0];
  return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
}

/** The disclosure text for the providers the status endpoint named. */
export function assistantDisclosure(
  providerLabels: readonly string[],
): AssistantDisclosureCopy {
  const providers = joinProviderLabels(providerLabels);
  return {
    heading: "Before you start",
    body: [
      `Your questions, and the business and customer data the assistant reads to answer them, are sent to ${providers} to generate replies. These services may process the data outside India.`,
      `The customer details the assistant looks up are stored encrypted with the conversation. A conversation you delete is removed for good after ${ASSISTANT_RETENTION.deletedDays} days, and one with no activity for ${ASSISTANT_RETENTION.inactiveDays} days is removed automatically. The record of changes the assistant made stays in the business audit log. The assistant follows your role’s permissions and asks before changing anything.`,
    ],
    checkbox: "I understand",
    action: "Start using the assistant",
    linkLabel: "How the assistant handles data",
  };
}

// ==================== allowance and settings (phase B) ====================

/**
 * The business allowance meter (brief §7.4, BE-AI-05, D6, D12). Messages,
 * never money. The composer line appears from `ASSISTANT_WARN_AT` of the
 * period's allowance; at 100 % sending stops until the period resets.
 */
export const ASSISTANT_WARN_AT = 0.8;

/** Default per-person daily message limit (BE-AI-06, D8); owners can change it or clear it. */
export const ASSISTANT_DEFAULT_DAILY_LIMIT = 100;

/** Upper bound an owner may set for the per-person daily limit. */
export const ASSISTANT_MAX_DAILY_LIMIT = 10_000;

/**
 * Per-turn token ceiling (BE-AI-07, D7): a turn that has spent this many
 * tokens across its model steps ends with `TURN_TOO_LARGE`.
 */
export const ASSISTANT_TURN_TOKEN_CEILING = 60_000;

/**
 * Roles an owner can switch the assistant off for (BE-AI-06, D2). Owners,
 * franchise owners and super admins always have it; ACCOUNTANT never does.
 */
export const ASSISTANT_OPTIONAL_ROLES = ["manager", "staff"] as const;
export type AssistantOptionalRole = (typeof ASSISTANT_OPTIONAL_ROLES)[number];

/** `settings.assistant` as the API stores and returns it. */
export interface AssistantSettings {
  /** Messages per person per business-local day; null = no extra limit. */
  dailyLimitPerPerson: number | null;
  /** Which optional roles may use the assistant. */
  roles: AssistantOptionalRole[];
  /** Provider slugs this business has switched off (D19). */
  disabledProviders: string[];
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  dailyLimitPerPerson: ASSISTANT_DEFAULT_DAILY_LIMIT,
  roles: ["manager", "staff"],
  disabledProviders: [],
};

/**
 * Read `settings.assistant` from a stored blob, filling defaults and dropping
 * anything malformed. Shared by the API (enforcement) and the web (the form).
 */
export function readAssistantSettings(raw: unknown): AssistantSettings {
  const s =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  let daily: number | null = DEFAULT_ASSISTANT_SETTINGS.dailyLimitPerPerson;
  if (s.dailyLimitPerPerson === null) daily = null;
  else if (
    typeof s.dailyLimitPerPerson === "number" &&
    Number.isInteger(s.dailyLimitPerPerson) &&
    s.dailyLimitPerPerson >= 1 &&
    s.dailyLimitPerPerson <= ASSISTANT_MAX_DAILY_LIMIT
  ) {
    daily = s.dailyLimitPerPerson;
  }
  const roles = Array.isArray(s.roles)
    ? ASSISTANT_OPTIONAL_ROLES.filter((r) => (s.roles as unknown[]).includes(r))
    : [...DEFAULT_ASSISTANT_SETTINGS.roles];
  const disabledProviders = Array.isArray(s.disabledProviders)
    ? [
        ...new Set(
          (s.disabledProviders as unknown[]).filter(
            (p): p is string => typeof p === "string" && p.length > 0,
          ),
        ),
      ].sort()
    : [];
  return { dailyLimitPerPerson: daily, roles, disabledProviders };
}

/**
 * Whether a role may use the assistant in a business with these settings.
 * Only MANAGER and STAFF can be switched off; any other agent role keeps it.
 */
export function assistantAllowsRole(
  settings: AssistantSettings,
  role: string,
): boolean {
  if ((ASSISTANT_OPTIONAL_ROLES as readonly string[]).includes(role)) {
    return settings.roles.includes(role as AssistantOptionalRole);
  }
  return true;
}

/** The meter state for a used/total pair (total null = unlimited). */
export type AllowanceState = "ok" | "warning" | "exhausted";

export function allowanceStateOf(
  used: number,
  total: number | null,
): AllowanceState {
  if (total === null) return "ok";
  if (used >= total) return "exhausted";
  if (total > 0 && used / total >= ASSISTANT_WARN_AT) return "warning";
  return "ok";
}
