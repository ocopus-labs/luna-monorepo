import { describe, expect, it } from 'vitest';
import {
  AGENT_MANAGE_ROLES,
  AGENT_ROLES,
  API_KEY_ROLES,
  ASSISTANT_DISCLOSURE_IS_DRAFT,
  ASSISTANT_DISCLOSURE_VERSION,
  ASSISTANT_RETENTION,
  ASSISTANT_WARN_AT,
  DEFAULT_ASSISTANT_SETTINGS,
  allowanceStateOf,
  assistantAllowsRole,
  readAssistantSettings,
  FEATURE_REGISTRY,
  NAV_ITEMS,
  USER_ROLES,
  assistantDisclosure,
  isAgentRole,
  joinProviderLabels,
} from '../src';

describe('assistant roles (BE-AI-17)', () => {
  it('excludes ACCOUNTANT from the assistant and API keys', () => {
    expect(AGENT_ROLES).not.toContain(USER_ROLES.ACCOUNTANT);
    expect(API_KEY_ROLES).not.toContain(USER_ROLES.ACCOUNTANT);
    expect(isAgentRole(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(isAgentRole(USER_ROLES.STAFF)).toBe(true);
  });

  it('only owners manage', () => {
    expect([...AGENT_MANAGE_ROLES].sort()).toEqual(
      [
        USER_ROLES.SUPER_ADMIN,
        USER_ROLES.FRANCHISE_OWNER,
        USER_ROLES.RESTAURANT_OWNER,
      ].sort(),
    );
    expect(API_KEY_ROLES).not.toContain(USER_ROLES.STAFF);
  });

  it('uses the assistant registry icon, never sparkles', () => {
    const feature = FEATURE_REGISTRY.find((f) => f.slug === 'ai-assistant');
    const nav = NAV_ITEMS.find((n) => n.id === 'assistant');
    expect(feature?.icon).toBe('assistant');
    expect(nav?.icon).toBe('assistant');
  });
});

describe('assistant disclosure (BE-AI-03, D10, D18)', () => {
  it('joins provider labels for a sentence', () => {
    expect(joinProviderLabels([])).toBe('our AI providers');
    expect(joinProviderLabels(['Groq'])).toBe('Groq');
    expect(joinProviderLabels(['Groq', 'Cerebras'])).toBe('Groq and Cerebras');
    expect(joinProviderLabels(['Groq', 'Cerebras', 'OpenRouter'])).toBe(
      'Groq, Cerebras and OpenRouter',
    );
  });

  it('names the providers and stays marked as a draft', () => {
    const copy = assistantDisclosure(['Groq', 'OpenRouter']);
    expect(copy.body[0]).toContain('Groq and OpenRouter');
    expect(copy.body.join(' ')).not.toMatch(/magic|✨/i);
    expect(ASSISTANT_DISCLOSURE_IS_DRAFT).toBe(true);
    expect(ASSISTANT_DISCLOSURE_VERSION).toMatch(/draft/);
  });
});

describe('disclosure retention wording (BE-AI-16, D11, D18)', () => {
  it('states the retention periods instead of "until you delete them"', () => {
    const text = assistantDisclosure(['Groq']).body.join(' ');
    expect(text).not.toMatch(/until you delete them/);
    expect(text).toContain(`${ASSISTANT_RETENTION.deletedDays} days`);
    expect(text).toContain(`${ASSISTANT_RETENTION.inactiveDays} days`);
  });

  it('bumped the disclosure version for the new wording', () => {
    expect(ASSISTANT_DISCLOSURE_VERSION).not.toBe('2026-10-11.draft');
  });
});

describe('assistant settings (BE-AI-06, D2, D8)', () => {
  it('defaults to 100 a day and both optional roles on', () => {
    expect(readAssistantSettings(undefined)).toEqual(DEFAULT_ASSISTANT_SETTINGS);
    expect(DEFAULT_ASSISTANT_SETTINGS).toEqual({
      dailyLimitPerPerson: 100,
      roles: ['manager', 'staff'],
      disabledProviders: [],
    });
  });

  it('keeps an explicit "no limit" and drops malformed values', () => {
    expect(readAssistantSettings({ dailyLimitPerPerson: null }).dailyLimitPerPerson).toBeNull();
    expect(readAssistantSettings({ dailyLimitPerPerson: 0 }).dailyLimitPerPerson).toBe(100);
    expect(readAssistantSettings({ dailyLimitPerPerson: 2.5 }).dailyLimitPerPerson).toBe(100);
    expect(
      readAssistantSettings({ roles: ['staff', 'accountant', 'restaurant_owner'] }).roles,
    ).toEqual(['staff']);
    expect(
      readAssistantSettings({ disabledProviders: ['groq', 'groq', 3, 'cerebras'] })
        .disabledProviders,
    ).toEqual(['cerebras', 'groq']);
  });

  it('only manager and staff can be switched off', () => {
    const none = readAssistantSettings({ roles: [] });
    expect(assistantAllowsRole(none, 'manager')).toBe(false);
    expect(assistantAllowsRole(none, 'staff')).toBe(false);
    expect(assistantAllowsRole(none, 'restaurant_owner')).toBe(true);
    expect(assistantAllowsRole(none, 'franchise_owner')).toBe(true);
  });
});

describe('allowance state (§7.4)', () => {
  it('warns from 80 % and stops at 100 %', () => {
    expect(ASSISTANT_WARN_AT).toBe(0.8);
    expect(allowanceStateOf(799, 1000)).toBe('ok');
    expect(allowanceStateOf(800, 1000)).toBe('warning');
    expect(allowanceStateOf(999, 1000)).toBe('warning');
    expect(allowanceStateOf(1000, 1000)).toBe('exhausted');
    expect(allowanceStateOf(0, 0)).toBe('exhausted');
    expect(allowanceStateOf(10_000, null)).toBe('ok');
  });
});
