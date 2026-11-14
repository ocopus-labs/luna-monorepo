// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrandSummary } from '@ocopus/client-core';

/**
 * CQ-10 (QA R-21 / V-15 / A-8 / A-3) + RE-11: Help & support on the More
 * sheet, the settings rail and Plan & billing; plans and pricing on the
 * auth pages; Brand HQ and "Turn on the Assistant" one tap away. Every link
 * is built from the deployment's env, web pages open in a new tab without
 * an opener, and the support email row only exists when one is configured.
 */
const env = vi.hoisted(() => {
  // client-core pulls in the ESC/POS encoder, which needs ImageData at import.
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
  return {
    values: {
      PUBLIC_APP_NAME: 'Luna',
      PUBLIC_MARKETING_URL: 'https://site.test',
      PUBLIC_SUPPORT_EMAIL: 'help@site.test',
    } as Record<string, string>,
    distribution: 'web',
  };
});
vi.mock('$lib/env', () => ({ publicEnv: () => env.values }));
vi.mock('$lib/platform', () => ({
  get DISTRIBUTION() {
    return env.distribution;
  },
}));

import { i18n } from '$lib/i18n/locale.svelte';
import PricingLink from '$lib/auth/PricingLink.svelte';
import BillingHelp from '$lib/billing/BillingHelp.svelte';
import SettingsRail from '$lib/settings/SettingsRail.svelte';
import HelpNav from './HelpNav.svelte';
import { helpLinks, pricingHref } from './help-links';

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  env.values.PUBLIC_SUPPORT_EMAIL = 'help@site.test';
  env.distribution = 'web';
  i18n.setDeviceOverride(null);
});

function open<P extends Record<string, unknown>>(component: Component<P>, props: P) {
  app = mount(component as Component<Record<string, unknown>>, { target: document.body, props });
  flushSync();
}

const link = (name: RegExp) =>
  [...document.querySelectorAll('a')].find((a) => name.test(a.textContent ?? '')) ?? null;

async function axeClean() {
  const result = await axe.run(document.body, { rules: { region: { enabled: false } } });
  expect(result.violations.map((v) => v.id)).toEqual([]);
}

describe('helpLinks', () => {
  it('builds guides, FAQ, contact and mailto from the env', () => {
    expect(helpLinks('https://luna.test', 'care@luna.test')).toEqual([
      { id: 'guides', href: 'https://luna.test/guides', external: true },
      { id: 'faq', href: 'https://luna.test/faq', external: true },
      { id: 'contact', href: 'https://luna.test/contact', external: true },
      { id: 'email', href: 'mailto:care@luna.test', external: false },
    ]);
    expect(pricingHref('https://luna.test')).toBe('https://luna.test/pricing');
  });

  it('leaves the email row out without a support address', () => {
    expect(helpLinks('https://luna.test', '').map((l) => l.id)).toEqual([
      'guides',
      'faq',
      'contact',
    ]);
  });
});

describe('More sheet help (HelpNav)', () => {
  it('links help in a new tab, mail without one, and Brand HQ + the Assistant in-app', async () => {
    open(HelpNav, {
      brands: [
        {
          id: 'b1',
          name: 'Dosa Co',
          slug: 'dosa co',
          status: 'active',
          logo: null,
          incomplete: false,
          role: 'franchise_owner',
          outlets: 3,
          ownerId: 'u1',
        } satisfies BrandSummary,
      ],
      assistantHref: '/restaurant/dosa/settings/features',
    });
    const guides = link(/Guides/)!;
    expect(guides.getAttribute('href')).toBe('https://site.test/guides');
    expect(guides.target).toBe('_blank');
    expect(guides.rel).toBe('noopener noreferrer');
    expect(guides.textContent).toContain('(opens in a new tab)');
    expect(link(/Common questions/)!.getAttribute('href')).toBe('https://site.test/faq');
    expect(link(/Contact us/)!.getAttribute('href')).toBe('https://site.test/contact');
    const mail = link(/Email support/)!;
    expect(mail.getAttribute('href')).toBe('mailto:help@site.test');
    expect(mail.target).toBe('');
    expect(link(/Dosa Co/)!.getAttribute('href')).toBe('/franchise/dosa%20co');
    const assistant = link(/Turn on the Assistant/)!;
    expect(assistant.getAttribute('href')).toBe('/restaurant/dosa/settings/features');
    expect(assistant.target).toBe('');
    await axeClean();
  });

  it('shows no Brand HQ, Assistant or email row when there is none', () => {
    env.values.PUBLIC_SUPPORT_EMAIL = '';
    open(HelpNav, { brands: [], assistantHref: null });
    expect(document.querySelector('nav[aria-label="Brand HQ"]')).toBeNull();
    expect(link(/Turn on the Assistant/)).toBeNull();
    expect(link(/Email support/)).toBeNull();
    expect(link(/Guides/)).not.toBeNull();
  });

  it('speaks Hindi and Marathi', () => {
    i18n.setDeviceOverride('hi');
    open(HelpNav, {});
    expect(document.body.textContent).toContain('मदद और सहायता');
    unmount(app!);
    i18n.setDeviceOverride('mr');
    app = mount(HelpNav as Component<Record<string, unknown>>, {
      target: document.body,
      props: {},
    });
    flushSync();
    expect(document.body.textContent).toContain('मदत आणि सहाय्य');
  });
});

describe('settings rail help', () => {
  it('ends the rail with Help & support', async () => {
    open(SettingsRail, {
      groups: [],
      base: '/restaurant/dosa/settings',
      active: null,
      essentials: [],
      marks: {},
    });
    const help = document.querySelector('[data-testid="settings-help"]')!;
    expect(help.textContent).toContain('Help & support');
    const faq = link(/Common questions/)!;
    expect(faq.getAttribute('href')).toBe('https://site.test/faq');
    expect(faq.rel).toBe('noopener noreferrer');
    await axeClean();
  });
});

describe('plans and pricing on sign-in and register', () => {
  it('links the pricing page in a new tab on the web', async () => {
    open(PricingLink, {});
    const pricing = link(/See plans and pricing/)!;
    expect(pricing.getAttribute('href')).toBe('https://site.test/pricing');
    expect(pricing.target).toBe('_blank');
    expect(pricing.rel).toBe('noopener noreferrer');
    await axeClean();
  });

  it('shows nothing in a store build (no purchase UI)', () => {
    env.distribution = 'play';
    open(PricingLink, {});
    expect(document.querySelector('[data-testid="pricing-link"]')).toBeNull();
  });
});

describe('Plan & billing: Questions? Talk to us', () => {
  it('offers the contact page and the support email', async () => {
    open(BillingHelp, {});
    expect(document.body.textContent).toContain('Questions? Talk to us');
    const contact = link(/Contact us/)!;
    expect(contact.getAttribute('href')).toBe('https://site.test/contact');
    expect(contact.rel).toBe('noopener noreferrer');
    expect(link(/Email support/)!.getAttribute('href')).toBe('mailto:help@site.test');
    await axeClean();
  });
});
