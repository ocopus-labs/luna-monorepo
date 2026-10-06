/**
 * Site-wide constants. One place to change the domain, the contact address and
 * the form endpoint when they're real.
 */

export const SITE = {
	name: 'ocopus',
	/** PLACEHOLDER — register the domain, then update here and in astro.config.mjs. */
	url: 'https://ocopus.in',
	tagline: 'One platform for the whole shop.',
	description:
		'ocopus runs billing, orders, stock, payments, customers, staff and GST for restaurants, salons, gyms and clinics, on one platform instead of six. Pre-launch, and I am looking for ten design-partner shops.',
	/** PLACEHOLDER — swap for a support@ address before launch. */
	email: 'rohitk290106@gmail.com',
	founder: 'Rohit Kushwaha',
	city: 'India',
} as const;

/**
 * Where the design-partner form POSTs.
 *
 * PLACEHOLDER. Create a form endpoint (Formspree, Basin, or a small Cloudflare
 * Worker + Resend) and set PUBLIC_FORM_ENDPOINT in .env. Until then the form
 * degrades to a mailto: fallback, which still works — it just converts worse.
 */
export const FORM_ENDPOINT = import.meta.env.PUBLIC_FORM_ENDPOINT ?? '';

export const NAV: { label: string; href: string }[] = [
	{ label: 'What’s built', href: '/product' },
	{ label: 'Who it’s for', href: '/for/restaurants' },
	{ label: 'Pricing', href: '/pricing' },
	{ label: 'About', href: '/about' },
];

export const CTA = {
	primary: { label: 'Apply to be a design partner', href: '/design-partners' },
	primaryShort: { label: 'Apply', href: '/design-partners' },
	secondary: { label: 'See what’s built', href: '/product' },
} as const;
