import type { IconName } from '@ocopus/ui';
import type { CapabilityReason } from '@ocopus/domain/browser';

/**
 * Every blocked, refused and failure state of the assistant (assistant brief
 * §5.8, PRD 15 AI-FR-03), keyed by the server's `code`. Copy is plain and
 * specific; the action is offered only to someone who can take it.
 */

export interface AssistantState {
  /** The code the state was chosen for (shown small for support on unknowns). */
  code: string;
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

export function stateForCode(code: string, ctx: StateContext): AssistantState {
  switch (code) {
    case 'ROLE_REQUIRED':
    case 'FORBIDDEN':
      return {
        code,
        title: "The assistant isn't available for your role",
        body: 'Ask the owner if you think you should have it.',
        icon: 'forbidden',
      };
    case 'NO_TOOLS':
      return {
        code,
        title: 'Your role has no assistant tools',
        body: 'Ask the owner to adjust your permissions.',
        icon: 'forbidden',
      };
    case 'FEATURE_DISABLED':
      return ctx.canManage
        ? {
            code,
            title: `The assistant is off for ${ctx.businessName}`,
            body: 'Turn it on to ask about orders, menu, stock and team.',
            icon: 'assistant',
            action: { label: 'Turn on in Features', href: `${ctx.tenant}/settings/features` },
          }
        : {
            code,
            title: 'The assistant is off',
            body: 'Ask the owner to turn it on.',
            icon: 'assistant',
          };
    case 'PLAN_FEATURE_REQUIRED':
    case 'FEATURE_NOT_IN_PLAN':
      return ctx.canManage
        ? {
            code,
            title: 'The assistant is part of Pro',
            body: 'Upgrade to ask about orders, menu, stock and team.',
            icon: 'assistant',
            action: { label: 'See plans', href: `${ctx.tenant}/settings/billing` },
          }
        : {
            code,
            title: 'Available on Pro',
            body: 'Ask the owner about upgrading.',
            icon: 'assistant',
          };
    case 'FEATURE_GRACE_READONLY':
      // The plan dropped below the assistant's tier and grace is running:
      // conversations stay readable, nothing can be sent.
      return ctx.canManage
        ? {
            code,
            title: 'Your plan no longer includes the assistant',
            body: 'Past conversations stay readable until the grace period ends. Choose a plan to keep asking.',
            icon: 'assistant',
            action: { label: 'Update billing', href: `${ctx.tenant}/settings/billing` },
          }
        : {
            code,
            title: 'The assistant is paused',
            body: 'Past conversations stay readable. Ask the owner about the plan.',
            icon: 'assistant',
          };
    case 'MESSAGE_NOT_FOUND':
    case 'NOTHING_TO_REGENERATE':
      return {
        code,
        title: 'That message is no longer in this conversation',
        body: 'The conversation changed. Reload it to see the latest.',
        icon: 'not-found',
      };
    case 'NO_PROVIDER':
    case 'PROVIDER_ERROR':
      return {
        code,
        title: "The assistant can't reach its AI service right now",
        body: 'Your conversation is saved. Try again in a moment.',
        icon: 'unreachable',
        retry: true,
      };
    case 'ASSISTANT_NOT_AVAILABLE':
      return {
        code,
        title: "The assistant isn't available here yet",
        body: 'It is switched off for this business while we finish the privacy notice for the AI services it uses.',
        icon: 'maintenance',
      };
    case 'NO_APPROVAL_SECRET':
      return {
        code,
        title: "The assistant isn't set up yet",
        body: ctx.supportEmail
          ? `An administrator has to finish setup. Contact ${ctx.supportEmail} if this keeps happening.`
          : 'An administrator has to finish setup.',
        icon: 'maintenance',
      };
    case 'SESSION_NOT_FOUND':
      return {
        code,
        title: 'This conversation was deleted or belongs to someone else',
        body: 'Your other conversations are still in the list.',
        icon: 'not-found',
        action: { label: 'Back to conversations', href: `${ctx.tenant}/assistant` },
      };
    case 'NETWORK':
      return {
        code,
        title: "Couldn't reach the server",
        body: 'Check the connection and try again. Your conversation is saved.',
        icon: 'wifi-off',
        retry: true,
      };
    default:
      return {
        code,
        title: 'Something went wrong',
        body: 'Your conversation is saved. Try again.',
        icon: 'error',
        retry: true,
      };
  }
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
