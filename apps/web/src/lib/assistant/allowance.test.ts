import { describe, expect, it } from 'vitest';
import { AgentError, type AgentQuota } from '@ocopus/client-core';
import {
  allowanceAudience,
  allowanceView,
  blockForQuotaError,
  meterTone,
  resetDate,
  stoppedCountsNote,
} from './allowance';
import { handoffQuestion } from './handoff';
import { assistantPanel, panelAllowedOn } from './panel.svelte';

const TZ = 'Asia/Kolkata';
const tenant = '/restaurant/masala';
const end = '2026-10-31T18:30:00.000Z';

function quota(
  business: Partial<AgentQuota['business']>,
  person: AgentQuota['person'] = null,
): AgentQuota {
  return {
    business: {
      state: 'ok',
      trial: false,
      periodStart: '2026-09-30T18:30:00.000Z',
      periodEnd: end,
      warnAt: 0.8,
      ...business,
    },
    person,
  };
}
const owner = { audience: 'owner' as const, timezone: TZ, tenant };
const manager = { ...owner, audience: 'manager' as const };
const staff = { ...owner, audience: 'staff' as const };

describe('allowance meter (assistant brief §7.4, D6, D12)', () => {
  it('shows nothing under 80 %', () => {
    expect(allowanceView(quota({ used: 500, limit: 1000, percent: 50 }), owner)).toEqual({
      line: null,
      block: null,
    });
  });

  it('owners see messages left from 80 %, with the reset date', () => {
    const v = allowanceView(
      quota({ state: 'warning', used: 788, limit: 1000, bonus: 0, percent: 78 }),
      owner,
    );
    expect(v.line?.text).toBe('212 messages left this month · resets 1 Nov');
  });

  it('managers see a percentage; staff see nothing at 80 %', () => {
    expect(allowanceView(quota({ state: 'warning', percent: 85 }), manager).line?.text).toBe(
      'Business allowance: 85% used this month · resets 1 Nov',
    );
    expect(allowanceView(quota({ state: 'warning' }), staff)).toEqual({ line: null, block: null });
  });

  it('at 100 % the composer is replaced, worded per role', () => {
    const o = allowanceView(quota({ state: 'exhausted', used: 1000, limit: 1000 }), owner).block;
    expect(o).toMatchObject({
      scope: 'business',
      action: { href: `${tenant}/settings/assistant-usage` },
    });
    expect(o?.body).toContain('1 Nov');
    expect(allowanceView(quota({ state: 'exhausted' }), manager).block?.body).toMatch(
      /Ask the owner/,
    );
    const s = allowanceView(quota({ state: 'exhausted' }), staff).block;
    expect(s?.title).toBe('The assistant is unavailable');
    expect(s?.action).toBeUndefined();
  });

  it('a spent person limit blocks with its own copy; near it, a person line', () => {
    const resetsAt = '2026-10-11T18:30:00.000Z';
    expect(allowanceView(quota({}, { used: 100, limit: 100, resetsAt }), staff).block?.title).toBe(
      "You've used your 100 messages for today",
    );
    expect(allowanceView(quota({}, { used: 92, limit: 100, resetsAt }), staff).line?.text).toBe(
      '8 of your 100 for today left',
    );
  });

  it('the business allowance wins over the person line', () => {
    const v = allowanceView(
      quota({ state: 'exhausted' }, { used: 99, limit: 100, resetsAt: end }),
      owner,
    );
    expect(v.block?.scope).toBe('business');
  });

  it('never mentions money', () => {
    const v = allowanceView(
      quota({ state: 'warning', used: 900, limit: 1000, percent: 90 }),
      owner,
    );
    expect(JSON.stringify(v)).not.toMatch(/₹|INR|rupee|cost/i);
  });

  it('a QUOTA_EXCEEDED refusal maps by scope before status catches up', () => {
    const person = new AgentError({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      details: { scope: 'person' },
    });
    expect(blockForQuotaError(person, staff)?.scope).toBe('person');
    const business = new AgentError({
      code: 'QUOTA_EXCEEDED',
      status: 429,
      details: { scope: 'business', resetsAt: end },
    });
    expect(blockForQuotaError(business, owner)?.body).toContain('1 Nov');
    expect(
      blockForQuotaError(new AgentError({ code: 'RATE_LIMITED', status: 429 }), owner),
    ).toBeNull();
  });

  it('a trial says "in the trial" and when it ends, never "this month"', () => {
    const t = allowanceView(
      quota({ trial: true, state: 'warning', used: 130, limit: 150, bonus: 0 }),
      owner,
    );
    expect(t.line?.text).toBe('20 messages left in the trial · trial ends 1 Nov');
    const b = allowanceView(quota({ trial: true, state: 'exhausted' }), manager).block;
    expect(b?.title).toBe("The trial's assistant allowance is used up");
    expect(b?.body).toMatch(/^The trial ends on 1 Nov\./);
  });

  it('reset dates are business-local', () => {
    expect(resetDate(end, TZ)).toBe('1 Nov');
    expect(resetDate('nope', TZ)).toBe('the start of next month');
  });

  it('tones, audiences and the stopped note', () => {
    expect(meterTone(null)).toBe('default');
    expect(meterTone(79)).toBe('default');
    expect(meterTone(80)).toBe('warning');
    expect(meterTone(100)).toBe('destructive');
    expect(allowanceAudience('manager', false)).toBe('manager');
    expect(allowanceAudience('restaurant_owner', false)).toBe('owner');
    expect(allowanceAudience('staff', false)).toBe('staff');
    expect(stoppedCountsNote(quota({}))).toBe(false);
    expect(stoppedCountsNote(quota({ state: 'warning' }))).toBe(true);
  });
});

describe('hand-off (AI-FR-42)', () => {
  it('sends the trimmed question with what was on screen, or nothing', () => {
    expect(handoffQuestion('  why did refunds go up?  ', 'Reports, 1 Oct – 7 Oct')).toBe(
      'why did refunds go up?\n\n(Asked from Reports, 1 Oct – 7 Oct)',
    );
    expect(handoffQuestion('which item sold most?')).toBe('which item sold most?');
    expect(handoffQuestion('   ')).toBeNull();
  });

  it('the panel hands a question over exactly once', () => {
    assistantPanel.reset();
    assistantPanel.handoff('Which tables are waiting?');
    expect(assistantPanel.open).toBe(true);
    expect(assistantPanel.sessionId).toBeNull();
    expect(assistantPanel.takeHandoff()).toBe('Which tables are waiting?');
    expect(assistantPanel.takeHandoff()).toBeNull();
    assistantPanel.reset();
    expect(assistantPanel.open).toBe(false);
  });

  it('an empty hand-off just opens a new conversation', () => {
    assistantPanel.reset();
    assistantPanel.showSession('s-1');
    assistantPanel.handoff('  ');
    expect(assistantPanel.sessionId).toBeNull();
    expect(assistantPanel.pendingHandoff).toBe(false);
    assistantPanel.reset();
  });
});

describe('launcher placement (D17)', () => {
  it.each([
    ['/restaurant/masala/pos', false],
    ['/restaurant/masala/kitchen-display', false],
    ['/restaurant/masala/tables/hall', false],
    ['/restaurant/masala/display', false],
    ['/restaurant/masala/assistant/abc', false],
    ['/restaurant/masala/dashboard', true],
    ['/restaurant/masala/dashboard/reports', true],
    ['/restaurant/masala/orders', true],
    ['/restaurant/masala/tables', true],
  ])('%s → %s', (path, allowed) => {
    expect(panelAllowedOn(path)).toBe(allowed);
  });
});
