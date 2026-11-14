import { dev } from '$app/environment';
import { allowsPurchaseUi } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { IconName } from '@ocopus/ui';
import { publicEnv } from '$lib/env';
import { resolveMarketingUrl } from '$lib/env-schema';
import { DISTRIBUTION } from '$lib/platform';

/**
 * Help, support and pricing links (CQ-10, QA R-21 / V-15 / A-8 / A-3): the
 * marketing site's guides, FAQ, contact and pricing pages
 * (`apps/marketing/src/pages`, `trailingSlash: 'never'`) and a mailto for
 * `PUBLIC_SUPPORT_EMAIL`. One list, so the user menu, the More sheet, the
 * settings rail and the auth pages can't drift apart.
 */
export type HelpLinkId = 'guides' | 'faq' | 'contact' | 'email';

export interface HelpLink {
  readonly id: HelpLinkId;
  readonly href: string;
  /** A web page: opens in a new tab (`rel="noopener noreferrer"`). A mailto opens the mail app. */
  readonly external: boolean;
}

/** `marketingUrl` is an origin with no trailing slash (`optionalUrl` in env-schema). */
export function helpLinks(marketingUrl: string, supportEmail: string): HelpLink[] {
  const links: HelpLink[] = [
    { id: 'guides', href: `${marketingUrl}/guides`, external: true },
    { id: 'faq', href: `${marketingUrl}/faq`, external: true },
    { id: 'contact', href: `${marketingUrl}/contact`, external: true },
  ];
  // No address configured: no dead "mailto:" row (the contact page still is one).
  if (supportEmail) links.push({ id: 'email', href: `mailto:${supportEmail}`, external: false });
  return links;
}

export function pricingHref(marketingUrl: string): string {
  return `${marketingUrl}/pricing`;
}

/**
 * The pricing page for this build, or null in a store build (Play / App
 * Store), which shows no purchase UI (native-apps-brief §5.3, NAT-07).
 */
export function currentPricingHref(): string | null {
  return allowsPurchaseUi(DISTRIBUTION) ? pricingHref(marketingOrigin()) : null;
}

/** The marketing origin for this deployment (PUBLIC_MARKETING_URL, else the dev/brand default). */
export function marketingOrigin(): string {
  return resolveMarketingUrl(publicEnv(), dev);
}

/** The links for this deployment. */
export function currentHelpLinks(): HelpLink[] {
  return helpLinks(marketingOrigin(), publicEnv().PUBLIC_SUPPORT_EMAIL);
}

const ICONS: Record<HelpLinkId, IconName> = {
  guides: 'books',
  faq: 'help',
  contact: 'chat',
  email: 'mail',
};

export function helpIcon(id: HelpLinkId): IconName {
  return ICONS[id];
}

export function helpLabel(id: HelpLinkId): string {
  switch (id) {
    case 'guides':
      return m.shell_help_guides();
    case 'faq':
      return m.shell_help_faq();
    case 'contact':
      return m.shell_help_contact();
    case 'email':
      return m.shell_help_email();
  }
}

/** Open a link from a menu item (menu rows can't be anchors): new tab, no opener. */
export function openHelpLink(link: HelpLink): void {
  if (link.external) window.open(link.href, '_blank', 'noopener,noreferrer');
  else window.location.href = link.href;
}
