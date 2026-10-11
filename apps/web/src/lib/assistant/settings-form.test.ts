import { describe, expect, it } from 'vitest';
import type { AgentSettings } from '@ocopus/client-core';
import {
  acknowledgedLine,
  allowanceSummary,
  formChanged,
  formFromSettings,
  parseDailyLimit,
  patchFromForm,
  validateForm,
} from './settings-form';

const settings: AgentSettings = {
  dailyLimitPerPerson: 100,
  roles: ['manager', 'staff'],
  disabledProviders: ['cerebras'],
  version: 3,
  providers: [
    { slug: 'groq', label: 'Groq', enabled: true },
    { slug: 'cerebras', label: 'Cerebras', enabled: false },
  ],
  allowance: {
    limit: 1000,
    trial: false,
    planName: 'Pro',
    periodStart: '2026-09-30T18:30:00.000Z',
    periodEnd: '2026-10-31T18:30:00.000Z',
  },
  consent: { acknowledged: 4, people: 6 },
};

describe('assistant settings form (BE-AI-06/10)', () => {
  it('loads from the server shape', () => {
    expect(formFromSettings(settings)).toEqual({
      dailyLimit: '100',
      manager: true,
      staff: true,
      enabledProviders: ['groq'],
    });
    expect(formFromSettings({ ...settings, dailyLimitPerPerson: null }).dailyLimit).toBe('');
  });

  it('validates the daily limit: blank, whole, 1..10,000', () => {
    expect(parseDailyLimit('')).toEqual({ value: null });
    expect(parseDailyLimit(' 1,200 ')).toEqual({ value: 1200 });
    expect(parseDailyLimit('0')).toHaveProperty('error');
    expect(parseDailyLimit('2.5')).toHaveProperty('error');
    expect(parseDailyLimit('10001')).toHaveProperty('error');
    expect(parseDailyLimit('abc')).toHaveProperty('error');
  });

  it('refuses switching off the last provider', () => {
    const form = { ...formFromSettings(settings), enabledProviders: [] };
    expect(validateForm(form, 2).providers).toMatch(/at least one/);
    expect(validateForm(formFromSettings(settings), 2)).toEqual({});
  });

  it('builds the patch with the loaded version and opt-outs', () => {
    const form = { dailyLimit: '', manager: true, staff: false, enabledProviders: ['cerebras'] };
    expect(patchFromForm(form, settings)).toEqual({
      dailyLimitPerPerson: null,
      roles: ['manager'],
      disabledProviders: ['groq'],
      expectedVersion: 3,
    });
  });

  it('notices changes', () => {
    expect(formChanged(formFromSettings(settings), settings)).toBe(false);
    expect(formChanged({ ...formFromSettings(settings), staff: false }, settings)).toBe(true);
    expect(formChanged({ ...formFromSettings(settings), dailyLimit: '50' }, settings)).toBe(true);
  });

  it('states the allowance in messages, never money', () => {
    expect(allowanceSummary(settings.allowance, 'Asia/Kolkata')).toBe(
      '1,000 messages a month on Pro · resets 1 Nov',
    );
    expect(
      allowanceSummary(
        { ...settings.allowance, trial: true, limit: 150, periodEnd: '2026-10-25T06:00:00.000Z' },
        'Asia/Kolkata',
      ),
    ).toBe('150 messages for the trial · ends 25 Oct');
    expect(
      allowanceSummary(
        { ...settings.allowance, limit: null, planName: 'Enterprise' },
        'Asia/Kolkata',
      ),
    ).toBe('Unlimited messages on Enterprise');
  });

  it('counts acknowledgements, never names', () => {
    expect(acknowledgedLine({ acknowledged: 4, people: 6 })).toBe(
      '4 of 6 people have acknowledged it',
    );
    expect(acknowledgedLine({ acknowledged: 1, people: 1 })).toBe(
      '1 of 1 person has acknowledged it',
    );
  });
});
