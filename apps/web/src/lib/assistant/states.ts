import { m } from '@ocopus/i18n/messages';
import type { IconName } from '@ocopus/ui';
import { getFeatureBySlug } from '@ocopus/domain/browser';
import { tierLabel } from '$lib/settings/feature-labels';
import type { CapabilityReason } from '@ocopus/domain/browser';

/**
 * Every blocked, refused and failure state of the assistant (assistant brief
 * §5.8, PRD 15 AI-FR-03), keyed by the server's `code`. Copy is plain and
 * specific; the action is offered only to someone who can take it.
 */

export interface AssistantState {
  /** The code the state was chosen for (never shown; tests and data-code). */
  code: string;
  /**
   * How the page draws it (archetypes §5): `locked` (plan or a switch the
   * owner controls), `restricted` (the role), `blocked` (switched off or not
   * set up by us), `missing` (gone), `error` (try again).
   */
  kind: 'locked' | 'restricted' | 'blocked' | 'missing' | 'error';
  title: string;
  body: string;
  icon: IconName;
  action?: { label: string; href: string };
  /** Show a Retry button. */
  retry?: boolean;
}

export interface StateContext {
  canManage: boolean;
  /** `/{type}/{slug}` of the business. */
  tenant: string;
  businessName: string;
  supportEmail?: string;
}

/** The plan the assistant starts on, from the registry (pricing v3: Growth). */
function assistantPlan(): string {
  const tier = getFeatureBySlug('ai-assistant')?.minimumTier ?? 'GROWTH';
  return tierLabel(tier);
}

export function stateForCode(code: string, ctx: StateContext): AssistantState {
  switch (code) {
    case 'ROLE_REQUIRED':
    case 'FORBIDDEN':
      return {
        code,
        kind: 'restricted',
        title: m.ai_u4_role_title(),
        body: m.ai_u4_role_body(),
        icon: 'forbidden',
      };
    case 'NO_TOOLS':
      return {
        code,
        kind: 'restricted',
        title: m.ai_u4_tools_title(),
        body: m.ai_u4_tools_body(),
        icon: 'forbidden',
      };
    case 'FEATURE_DISABLED':
      return ctx.canManage
        ? {
            code,
            kind: 'locked',
            title: m.ai_u4_off_title_owner({ business: ctx.businessName }),
            body: m.ai_u4_off_body_owner(),
            icon: 'assistant',
            action: { label: m.ai_u4_off_action(), href: `${ctx.tenant}/settings/features` },
          }
        : {
            code,
            kind: 'locked',
            title: m.ai_u4_off_title(),
            body: m.ai_u4_off_body(),
            icon: 'assistant',
          };
    case 'PLAN_FEATURE_REQUIRED':
    case 'FEATURE_NOT_IN_PLAN':
      return {
        code,
        kind: 'locked',
        title: m.ai_u4_plan_title({ plan: assistantPlan() }),
        body: ctx.canManage ? m.ai_u4_plan_body_owner() : m.ai_u4_plan_body(),
        icon: 'assistant',
        ...(ctx.canManage
          ? { action: { label: m.ai_u4_see_plans(), href: `${ctx.tenant}/settings/billing` } }
          : {}),
      };
    case 'FEATURE_GRACE_READONLY':
      // The plan dropped below the assistant's tier and grace is running:
      // conversations stay readable, nothing can be sent.
      return ctx.canManage
        ? {
            code,
            kind: 'locked',
            title: m.ai_u4_grace_title_owner(),
            body: m.ai_u4_grace_body_owner(),
            icon: 'assistant',
            action: { label: m.ai_u4_grace_action(), href: `${ctx.tenant}/settings/billing` },
          }
        : {
            code,
            kind: 'locked',
            title: m.ai_u4_grace_title(),
            body: m.ai_u4_grace_body(),
            icon: 'assistant',
          };
    case 'MESSAGE_NOT_FOUND':
    case 'NOTHING_TO_REGENERATE':
      return {
        code,
        kind: 'missing',
        title: m.ai_u4_gone_title(),
        body: m.ai_u4_gone_body(),
        icon: 'not-found',
      };
    case 'NO_PROVIDER':
    case 'PROVIDER_ERROR':
      return {
        code,
        kind: 'error',
        title: m.ai_u4_provider_title(),
        body: m.ai_u4_provider_body(),
        icon: 'unreachable',
        retry: true,
      };
    case 'ASSISTANT_NOT_AVAILABLE':
      // The server's kill switch (compliance PR-1): never name the setting.
      return {
        code,
        kind: 'blocked',
        title: m.ai_u4_not_yet_title(),
        body: m.ai_u4_not_yet_body(),
        icon: 'privacy',
      };
    case 'NO_APPROVAL_SECRET':
      return {
        code,
        kind: 'blocked',
        title: m.ai_u4_setup_title(),
        body: ctx.supportEmail
          ? m.ai_u4_setup_body({ email: ctx.supportEmail })
          : m.ai_u4_setup_body_plain(),
        icon: 'maintenance',
      };
    case 'SESSION_NOT_FOUND':
      return {
        code,
        kind: 'missing',
        title: m.ai_u4_missing_title(),
        body: m.ai_u4_missing_body(),
        icon: 'not-found',
        action: { label: m.ai_u4_missing_action(), href: `${ctx.tenant}/assistant` },
      };
    case 'NETWORK':
      return {
        code,
        kind: 'error',
        title: m.ai_u4_network_title(),
        body: m.ai_u4_network_body(),
        icon: 'wifi-off',
        retry: true,
      };
    default:
      return {
        code,
        kind: 'error',
        title: m.ai_u4_error_title(),
        body: m.ai_u4_error_body(),
        icon: 'error',
        retry: true,
      };
  }
}

/**
 * Codes that block the whole assistant page (no conversation list, no
 * composer): the server says the assistant can't be used here at all.
 * Grace (past conversations readable) and transient failures are not.
 */
export function blocksWholePage(code: string | null): boolean {
  return (
    code === 'ASSISTANT_NOT_AVAILABLE' ||
    code === 'NO_APPROVAL_SECRET' ||
    code === 'NO_TOOLS' ||
    code === 'FEATURE_DISABLED' ||
    code === 'PLAN_FEATURE_REQUIRED' ||
    code === 'FEATURE_NOT_IN_PLAN' ||
    code === 'ROLE_REQUIRED' ||
    code === 'FORBIDDEN'
  );
}

/** The capability-map reason for a refused page, as a code. */
export function codeForReason(reason: CapabilityReason | null): string {
  switch (reason) {
    case 'feature_disabled':
    case 'feature_unavailable_for_type':
      return 'FEATURE_DISABLED';
    case 'plan':
      return 'PLAN_FEATURE_REQUIRED';
    case 'role':
    case 'permission':
      return 'ROLE_REQUIRED';
    default:
      return 'ROLE_REQUIRED';
  }
}

/**
 * What the composer says instead of its placeholder, and the line above it,
 * for a state that blocks or narrows sending (§5.8, §7.4).
 */
export function composerNotice(
  code: string,
  ctx: { retryInSeconds?: number },
): { reason: string; line?: string } | null {
  switch (code) {
    case 'RATE_LIMITED':
      return {
        reason: 'Too many messages at once',
        line: `Too many messages at once. Try again in ${Math.max(1, ctx.retryInSeconds ?? 0)} s`,
      };
    case 'QUOTA_EXCEEDED':
      // The composer shows the allowance block instead (allowance.ts); this
      // is the fallback for a view without one.
      return {
        reason: 'The assistant allowance is used up',
        line: 'The assistant allowance is used up for now.',
      };
    case 'TURN_TOO_LARGE':
      return {
        reason: 'Try a narrower question',
        line: 'That question needed too much work in one go. Try a narrower range or one item at a time.',
      };
    default:
      return null;
  }
}
