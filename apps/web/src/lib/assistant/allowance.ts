import type { AgentError, AgentQuota } from '@ocopus/client-core';
import { AGENT_MANAGE_ROLES, ASSISTANT_WARN_AT, USER_ROLES } from '@ocopus/domain/browser';

/**
 * The allowance in words (assistant brief §7.4, D6, D12): messages, never
 * money. Pure, so the thresholds and the per-role copy are unit-tested.
 *
 * The server already trims `quota` by role (owners get counts, managers a
 * percentage, staff only the state), so these functions never have numbers
 * they should not show; the audience only picks the sentence.
 */

export type AllowanceAudience = 'owner' | 'manager' | 'staff';

export function allowanceAudience(role: string, canManage: boolean): AllowanceAudience {
  if (canManage || (AGENT_MANAGE_ROLES as readonly string[]).includes(role)) return 'owner';
  return role === USER_ROLES.MANAGER ? 'manager' : 'staff';
}

/** "1 Nov" in the business timezone. */
export function resetDate(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'the start of next month';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(date);
  }
}

const count = (n: number) => n.toLocaleString('en-IN');

/** A line above the composer (from 80 %), or null. */
export interface AllowanceLine {
  text: string;
  scope: 'business' | 'person';
}

/** The composer is replaced by this (100 %), or null. */
export interface AllowanceBlock {
  scope: 'business' | 'person';
  title: string;
  body: string;
  /** Owners: where to look. Packs ("Add messages") are not sold yet (D9). */
  action?: { label: string; href: string };
}

export interface AllowanceView {
  line: AllowanceLine | null;
  block: AllowanceBlock | null;
}

export interface AllowanceContext {
  audience: AllowanceAudience;
  timezone: string;
  /** `/{type}/{slug}` of the business. */
  tenant: string;
}

function businessBlock(resets: string, ctx: AllowanceContext, trial = false): AllowanceBlock {
  const title = trial
    ? "The trial's assistant allowance is used up"
    : "This month's assistant allowance is used up";
  const when = trial ? `The trial ends on ${resets}.` : `It resets on ${resets}.`;
  if (ctx.audience === 'owner') {
    return {
      scope: 'business',
      title,
      body: `${when} Past conversations stay readable.`,
      action: { label: 'View usage', href: `${ctx.tenant}/settings/assistant-usage` },
    };
  }
  if (ctx.audience === 'manager') {
    return {
      scope: 'business',
      title,
      body: `${when} Ask the owner if you need more.`,
    };
  }
  return {
    scope: 'business',
    title: 'The assistant is unavailable',
    body: `It's back on ${resets}. Past conversations stay readable.`,
  };
}

function personBlock(limit: number): AllowanceBlock {
  return {
    scope: 'person',
    title: `You've used your ${count(limit)} messages for today`,
    body: 'More at midnight.',
  };
}

/**
 * What the composer shows for this allowance. A spent person limit wins over
 * a business warning (it is the one stopping this person now); a spent
 * business allowance wins over everything.
 */
export function allowanceView(quota: AgentQuota | null, ctx: AllowanceContext): AllowanceView {
  if (!quota) return { line: null, block: null };
  const { business, person } = quota;
  const resets = resetDate(business.periodEnd, ctx.timezone);

  if (business.state === 'exhausted') {
    return { line: null, block: businessBlock(resets, ctx, business.trial) };
  }
  const period = business.trial ? 'in the trial' : 'this month';
  const resetsWord = business.trial ? 'trial ends' : 'resets';
  if (person && person.used >= person.limit)
    return { line: null, block: personBlock(person.limit) };

  if (person && person.limit > 0 && person.used / person.limit >= ASSISTANT_WARN_AT) {
    const left = person.limit - person.used;
    return {
      line: {
        scope: 'person',
        text: `${count(left)} of your ${count(person.limit)} for today left`,
      },
      block: null,
    };
  }

  if (business.state === 'warning') {
    if (
      ctx.audience === 'owner' &&
      typeof business.used === 'number' &&
      typeof business.limit === 'number'
    ) {
      const total = business.limit + (business.bonus ?? 0);
      const left = Math.max(0, total - business.used);
      return {
        line: {
          scope: 'business',
          text: `${count(left)} ${left === 1 ? 'message' : 'messages'} left ${period} · ${resetsWord} ${resets}`,
        },
        block: null,
      };
    }
    if (ctx.audience !== 'staff' && typeof business.percent === 'number') {
      return {
        line: {
          scope: 'business',
          text: `Business allowance: ${business.percent}% used ${period} · ${resetsWord} ${resets}`,
        },
        block: null,
      };
    }
  }
  return { line: null, block: null };
}

/**
 * A `QUOTA_EXCEEDED` refusal before status has caught up: the same block,
 * from the error's `details` (scope and reset).
 */
export function blockForQuotaError(
  error: AgentError,
  ctx: AllowanceContext,
): AllowanceBlock | null {
  if (error.code !== 'QUOTA_EXCEEDED') return null;
  const resetsAt = typeof error.details?.resetsAt === 'string' ? error.details.resetsAt : '';
  if (error.quotaScope === 'person') {
    return {
      scope: 'person',
      title: "You've used your assistant messages for today",
      body: 'More at midnight.',
    };
  }
  return businessBlock(
    resetsAt ? resetDate(resetsAt, ctx.timezone) : 'the start of next month',
    ctx,
  );
}

/** "Stopped" also says it counted, only when the allowance is short (§5.2). */
export function stoppedCountsNote(quota: AgentQuota | null): boolean {
  if (!quota) return false;
  return quota.business.state !== 'ok';
}

/** The bar's tone on the usage page (§7.4): primary, warning from 80 %, destructive at 100 %. */
export function meterTone(percent: number | null): 'default' | 'warning' | 'destructive' {
  if (percent === null) return 'default';
  if (percent >= 100) return 'destructive';
  if (percent >= ASSISTANT_WARN_AT * 100) return 'warning';
  return 'default';
}
