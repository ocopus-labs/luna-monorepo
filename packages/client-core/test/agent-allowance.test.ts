import { describe, expect, it } from 'vitest';
import {
  AgentError,
  agentErrorOf,
  parseAgentQuota,
  parseAgentSettings,
  parseAgentStatus,
  parseAgentUsage,
} from '../src';

/** Contract v1.8 (BE-AI-05/06): the allowance, usage and settings parsers. */

describe('parseAgentQuota', () => {
  it('reads an owner block with counts and a person limit', () => {
    const raw = {
      business: {
        state: 'warning',
        trial: false,
        periodStart: '2026-09-30T18:30:00.000Z',
        periodEnd: '2026-10-31T18:30:00.000Z',
        warnAt: 0.8,
        percent: 85,
        used: 850,
        limit: 1000,
        bonus: 0,
      },
      person: { used: 3, limit: 100, resetsAt: '2026-10-11T18:30:00.000Z' },
    };
    expect(parseAgentQuota(raw)).toEqual(raw);
  });

  it('keeps what the server trimmed out of a staff block absent', () => {
    const q = parseAgentQuota({
      business: { state: 'exhausted', periodStart: 'a', periodEnd: 'b', warnAt: 0.8 },
    });
    expect(q?.business).not.toHaveProperty('percent');
    expect(q?.business).not.toHaveProperty('used');
    expect(q?.person).toBeNull();
  });

  it('an unknown state is ok, an unlimited limit is null, junk is null', () => {
    expect(parseAgentQuota({ business: { state: 'weird', limit: null } })?.business).toMatchObject({
      state: 'ok',
      limit: null,
    });
    expect(parseAgentQuota(null)).toBeNull();
    expect(parseAgentQuota({ messagesUsed: 3 })).toBeNull();
  });

  it('status carries the quota', () => {
    const s = parseAgentStatus({
      ready: true,
      quota: { business: { state: 'ok', periodStart: 'a', periodEnd: 'b', warnAt: 0.8 } },
    });
    expect(s.ready && s.quota?.business.state).toBe('ok');
  });
});

describe('parseAgentUsage', () => {
  it('reads totals, days and active people, and never a cost', () => {
    const u = parseAgentUsage({
      scope: 'business',
      from: '2026-10-01',
      to: '2026-10-11',
      totals: { messages: 12, tokens: 3400, costMinor: 0, currency: 'INR', activePeople: 3 },
      daily: [{ date: '2026-10-02', messages: 4, tokens: 900, costMinor: 0 }],
    });
    expect(u.totals).toEqual({ messages: 12, tokens: 3400, activePeople: 3 });
    expect(u.daily).toEqual([{ date: '2026-10-02', messages: 4, tokens: 900 }]);
    expect(JSON.stringify(u)).not.toMatch(/cost|currency|INR/);
  });

  it('personal usage has no active-people count', () => {
    expect(parseAgentUsage({ scope: 'me', totals: {} }).totals.activePeople).toBeNull();
  });
});

describe('parseAgentSettings', () => {
  it('reads the owner settings and drops unknown roles', () => {
    const s = parseAgentSettings({
      dailyLimitPerPerson: null,
      roles: ['manager', 'accountant'],
      disabledProviders: ['groq'],
      version: 3,
      providers: [{ slug: 'groq', label: 'Groq', enabled: false }],
      allowance: { limit: 1000, trial: false, planName: 'Pro', periodStart: 'a', periodEnd: 'b' },
      consent: { acknowledged: 2, people: 4 },
    });
    expect(s).toMatchObject({
      dailyLimitPerPerson: null,
      roles: ['manager'],
      version: 3,
      providers: [{ slug: 'groq', label: 'Groq', enabled: false }],
      allowance: { limit: 1000, planName: 'Pro' },
      consent: { acknowledged: 2, people: 4 },
    });
  });
});

describe('QUOTA_EXCEEDED details', () => {
  it('keeps the scope and reset from the server', () => {
    const e = agentErrorOf({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message: 'x',
      details: { scope: 'person', resetsAt: '2026-10-11T18:30:00.000Z' },
    });
    expect(e.quotaScope).toBe('person');
    expect(e.details?.resetsAt).toBe('2026-10-11T18:30:00.000Z');
  });

  it('an error without details has no scope', () => {
    expect(new AgentError({ code: 'QUOTA_EXCEEDED', status: 429 }).quotaScope).toBeNull();
  });
});
