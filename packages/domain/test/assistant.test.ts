import { describe, expect, it } from 'vitest';
import {
  AGENT_MANAGE_ROLES,
  AGENT_ROLES,
  API_KEY_ROLES,
  ASSISTANT_DISCLOSURE_IS_DRAFT,
  ASSISTANT_DISCLOSURE_VERSION,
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
