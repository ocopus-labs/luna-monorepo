import { describe, expect, it } from 'vitest';
import { USER_ROLES } from '@ocopus/domain/browser';
import type { BusinessContext } from '@ocopus/client-core';
import { blocksWholePage, codeForReason, composerNotice, stateForCode } from './states';
import { suggestionsFor } from './suggestions';
import { conversationMarkdown, exportFilename } from './export';
import { assistantAccess } from '$lib/access/assistant-access';
import { capabilitySetFor } from '$lib/testing/capability-set';

const owner = { canManage: true, tenant: '/restaurant/masala', businessName: 'Masala Junction' };
const staff = { ...owner, canManage: false };

describe('assistant states by code (assistant brief §5.8, AI-FR-03)', () => {
  it.each([
    ['ROLE_REQUIRED', "The assistant isn't part of your role"],
    ['NO_TOOLS', 'Your role has nothing the assistant can look up'],
    ['NO_PROVIDER', "The assistant can't reach its AI service right now"],
    ['PROVIDER_ERROR', "The assistant can't reach its AI service right now"],
    ['NO_APPROVAL_SECRET', "The assistant isn't set up yet"],
    ['ASSISTANT_NOT_AVAILABLE', "The assistant isn't open to businesses yet"],
    ['SESSION_NOT_FOUND', 'This conversation was deleted or belongs to someone else'],
    ['NETWORK', "Couldn't reach the server"],
    ['SOMETHING_NEW', 'Something went wrong'],
  ])('%s has its own state', (code, title) => {
    expect(stateForCode(code, staff).title).toBe(title);
  });

  it('feature off: the owner gets the Features link, others ask the owner', () => {
    const o = stateForCode('FEATURE_DISABLED', owner);
    expect(o.title).toBe('The assistant is off for Masala Junction');
    expect(o.action).toEqual({
      label: 'Turn on in Features',
      href: '/restaurant/masala/settings/features',
    });
    const s = stateForCode('FEATURE_DISABLED', staff);
    expect(s.body).toBe('Ask the owner to turn it on.');
    expect(s.action).toBeUndefined();
  });

  it('below its plan: names the plan from the registry; only the owner sees the plans link', () => {
    expect(stateForCode('PLAN_FEATURE_REQUIRED', owner).title).toBe(
      'The assistant comes with Growth',
    );
    expect(stateForCode('PLAN_FEATURE_REQUIRED', owner).action?.label).toBe('See plans');
    expect(stateForCode('PLAN_FEATURE_REQUIRED', staff).action).toBeUndefined();
  });

  it("the feature guard's plan code reads the same as PLAN_FEATURE_REQUIRED", () => {
    expect(stateForCode('FEATURE_NOT_IN_PLAN', owner).action).toEqual({
      label: 'See plans',
      href: '/restaurant/masala/settings/billing',
    });
  });

  it('downgraded in grace: readable history, no Retry, billing for the owner', () => {
    const o = stateForCode('FEATURE_GRACE_READONLY', owner);
    expect(o.retry).toBeUndefined();
    expect(o.action?.label).toBe('Update billing');
    expect(stateForCode('FEATURE_GRACE_READONLY', staff).action).toBeUndefined();
  });

  it('a vanished message is not retried', () => {
    expect(stateForCode('MESSAGE_NOT_FOUND', owner).retry).toBeUndefined();
    expect(stateForCode('NOTHING_TO_REGENERATE', owner).retry).toBeUndefined();
  });

  it('provider down and unknown errors offer Retry', () => {
    expect(stateForCode('NO_PROVIDER', staff).retry).toBe(true);
    expect(stateForCode('SOMETHING_NEW', staff)).toMatchObject({
      code: 'SOMETHING_NEW',
      retry: true,
    });
  });

  it('the server kill switch never names a setting or env var', () => {
    const s = stateForCode('ASSISTANT_NOT_AVAILABLE', owner);
    expect(s.kind).toBe('blocked');
    expect(`${s.title} ${s.body}`).not.toMatch(/AI_TENANT|ENABLE|GROQ|_API_KEY|env/);
    expect(s.action).toBeUndefined();
  });

  it('whole-page blocks: switched off, not set up, plan and role; not grace or transient', () => {
    for (const code of [
      'ASSISTANT_NOT_AVAILABLE',
      'NO_APPROVAL_SECRET',
      'NO_TOOLS',
      'FEATURE_NOT_IN_PLAN',
    ])
      expect(blocksWholePage(code)).toBe(true);
    for (const code of ['FEATURE_GRACE_READONLY', 'NO_PROVIDER', 'NETWORK', 'RATE_LIMITED', null])
      expect(blocksWholePage(code)).toBe(false);
  });

  it('roles are restricted, plans and switches locked', () => {
    expect(stateForCode('ROLE_REQUIRED', staff).kind).toBe('restricted');
    expect(stateForCode('FEATURE_DISABLED', staff).kind).toBe('locked');
    expect(stateForCode('PLAN_FEATURE_REQUIRED', staff).kind).toBe('locked');
  });

  it('maps capability reasons to codes', () => {
    expect(codeForReason('role')).toBe('ROLE_REQUIRED');
    expect(codeForReason('feature_disabled')).toBe('FEATURE_DISABLED');
    expect(codeForReason('plan')).toBe('PLAN_FEATURE_REQUIRED');
  });

  it('composer lines for rate limit, quota and a too-large turn', () => {
    expect(composerNotice('RATE_LIMITED', { retryInSeconds: 12 })?.line).toBe(
      'Too many messages at once. Try again in 12 s',
    );
    expect(composerNotice('QUOTA_EXCEEDED', {})?.reason).toBe('The assistant allowance is used up');
    expect(composerNotice('TURN_TOO_LARGE', {})?.line).toMatch(/narrower range/);
    expect(composerNotice('UNKNOWN', {})).toBeNull();
  });

  it('never uses AI cliché copy', () => {
    const codes = [
      'ROLE_REQUIRED',
      'NO_TOOLS',
      'FEATURE_DISABLED',
      'PLAN_FEATURE_REQUIRED',
      'NO_PROVIDER',
    ];
    for (const code of codes) {
      const s = stateForCode(code, owner);
      expect(`${s.title} ${s.body}`).not.toMatch(/magic|✨|AI-powered|sparkle/i);
    }
  });
});

describe('suggestions (§5.1, D3)', () => {
  const all = ['analytics', 'inventory', 'tables', 'orders', 'team', 'reservations', 'menu'];
  it('STAFF never get a money question', () => {
    const chips = suggestionsFor(USER_ROLES.STAFF, all);
    expect(chips).toHaveLength(4);
    expect(chips.join(' ')).not.toMatch(/yesterday compare|best sellers|sales|revenue/i);
  });
  it('owners get the comparison question when analytics is on', () => {
    expect(suggestionsFor(USER_ROLES.RESTAURANT_OWNER, all)[0]).toBe(
      'How did yesterday compare to last Tuesday?',
    );
  });
  it('only suggests what the business has switched on', () => {
    expect(suggestionsFor(USER_ROLES.MANAGER, ['orders'])).toEqual([
      'Which orders are still being prepared?',
    ]);
  });
});

describe('export (AI-FR-08)', () => {
  it('writes Markdown in the business timezone', () => {
    const md = conversationMarkdown(
      'Low stock',
      [
        {
          id: '1',
          role: 'user',
          parts: [{ type: 'text', text: 'What is low?' }],
          createdAt: '2026-10-11T08:30:00Z',
        },
        {
          id: '2',
          role: 'assistant',
          parts: [
            {
              type: 'dynamic-tool',
              toolName: 'get-low-stock-alerts',
              toolCallId: 'c',
              state: 'output-available',
            },
            { type: 'text', text: 'Paneer is low.' },
          ],
          createdAt: '2026-10-11T08:30:05Z',
        },
      ],
      'Asia/Kolkata',
    );
    expect(md).toContain('# Low stock');
    expect(md).toContain('14:00');
    expect(md).toContain('_Used: Read low stock alerts_');
    expect(md).toContain('Paneer is low.');
    expect(exportFilename('Low stock: today!')).toBe('low-stock-today.md');
  });
});

function context(
  role: string,
  enabledFeatures: string[],
  tier: 'PRO' | 'FREE' = 'PRO',
): BusinessContext {
  return {
    role,
    graceActive: false,
    business: {
      id: 'b1',
      slug: 'masala',
      type: 'restaurant',
      name: 'Masala',
      status: 'active',
      enabledFeatures,
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    },
    subscription: { planFeatures: tier === 'PRO' ? { 'ai-assistant': true } : {} },
  } as unknown as BusinessContext;
}

const gate = (c: BusinessContext) => assistantAccess(c, capabilitySetFor(c));

describe('assistant gate from the capability map (AI-FR-01)', () => {
  it('ACCOUNTANT is refused by role, so no agent call is ever made', () => {
    const access = gate(context(USER_ROLES.ACCOUNTANT, ['ai-assistant']));
    expect(access.allowed).toBe(false);
    expect(access.reason).toBe('role');
  });
  it('STAFF with the feature on is allowed and cannot manage', () => {
    const access = gate(context(USER_ROLES.STAFF, ['ai-assistant']));
    expect(access.allowed).toBe(true);
    expect(access.canManage).toBe(false);
  });
  it('feature off is its own reason', () => {
    const access = gate(context(USER_ROLES.RESTAURANT_OWNER, []));
    expect(access.allowed).toBe(false);
    expect(access.canManage).toBe(true);
    expect(access.reason).not.toBe('role');
  });
});
