/**
 * The four verticals the business-adapter already supports.
 *
 * The adapter maps generic resources (operations, catalog, scheduling) onto each
 * trade's own vocabulary — order/appointment, menu/service list, table/slot. The
 * `vocab` field below is the marketing-facing version of that same mapping, and
 * it is the proof that this is one engine rather than four products.
 *
 * Photo URLs were resolved from Unsplash photo pages and verified to return
 * image/jpeg before being written here. Do not hand-edit the photo IDs.
 */

export interface Vertical {
	slug: string;
	/** Plural, as an owner would say it. */
	label: string;
	/** Used in running copy: "a restaurant", "a salon". */
	article: string;
	navLabel: string;
	headline: string;
	standfirst: string;
	/** The specific, unglamorous problems. No superlatives. */
	pains: { title: string; body: string }[];
	/** What the adapter renames. Left = generic engine, right = this trade. */
	vocab: [string, string][];
	/** Module slugs worth calling out on this page. */
	spotlight: string[];
	photo: { src: string; alt: string; credit: string };
	/** Honest status line — restaurants are furthest along. */
	readiness: string;
}

const u = (id: string) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1400&q=70`;

export const VERTICALS: Vertical[] = [
	{
		slug: 'restaurants',
		label: 'Restaurants',
		article: 'a restaurant',
		navLabel: 'Restaurants & cafés',
		headline: 'Built for the rush, not for the demo.',
		standfirst:
			'Restaurants are the hardest version of this problem: tables, kitchen, delivery, thin margins, and a bill that has to be right the first time. I started here on purpose.',
		pains: [
			{
				title: 'The bill and the kitchen disagree',
				body: 'A modifier gets rung up but never reaches the pass. ocopus routes every line to the right station and keeps the ticket and the bill the same object.',
			},
			{
				title: 'Stock is a guess until you count it',
				body: 'Every sale deducts ingredients inside the same transaction that takes the money, so there is no window where the count and the till disagree.',
			},
			{
				title: 'The aggregator owns your customer',
				body: 'Your QR and online ordering page carries your branding, keeps your customer list, and hands you the whole margin instead of a commission.',
			},
			{
				title: 'GST is a monthly evening you lose',
				body: 'Tax is computed at the line, e-invoices carry an IRN, and the export lands in Tally or Zoho instead of a spreadsheet you rebuild each month.',
			},
		],
		vocab: [
			['Operations', 'Orders & KOTs'],
			['Catalogue', 'Menu, variants, modifiers'],
			['Scheduling', 'Tables & reservations'],
			['Fulfilment', 'Dine-in, takeaway, delivery'],
		],
		spotlight: ['tables', 'kds', 'qr-ordering', 'delivery', 'inventory', 'analytics'],
		photo: {
			src: u('photo-1764955193589-f5db4261e02c'),
			alt: 'A tandoori restaurant window at dusk, open seven days, lit from inside',
			credit: 'https://unsplash.com/photos/Iv8FaoSULgg',
		},
		readiness: 'Deepest vertical. This is where the first ten design partners are coming from.',
	},
	{
		slug: 'salons',
		label: 'Salons & spas',
		article: 'a salon',
		navLabel: 'Salons & spas',
		headline: 'The chair is the table. The service is the menu.',
		standfirst:
			'Same engine, different vocabulary. A booking is an order against a person and a slot rather than a table, and the platform already knows the difference.',
		pains: [
			{
				title: 'Two people booked to one stylist',
				body: 'Appointments are held against a specific staff member and a specific duration, so the same half-hour cannot be sold twice.',
			},
			{
				title: 'Commission worked out by hand',
				body: 'Each service carries who performed it, so the split is a report rather than a Sunday evening with a calculator.',
			},
			{
				title: 'Product stock and service stock are the same stock',
				body: 'Retail shampoo and back-bar consumption both come off one inventory, which is the only way the margin is real.',
			},
			{
				title: 'Regulars are in someone’s phone',
				body: 'Customer history, preferences and visit cadence sit in the business, not in a stylist’s contacts when they leave.',
			},
		],
		vocab: [
			['Operations', 'Appointments'],
			['Catalogue', 'Service list & durations'],
			['Scheduling', 'Staff calendars'],
			['Fulfilment', 'In-chair & at-home'],
		],
		spotlight: ['appointments', 'services', 'team', 'scheduling', 'loyalty', 'inventory'],
		photo: {
			src: u('photo-1776850476481-2bccba2e35c7'),
			alt: 'Two chairs working at once in a modern salon, mirrors down the wall',
			credit: 'https://unsplash.com/photos/iOdWp__E6AA',
		},
		readiness: 'Adapter and modules built. Opens properly once restaurant retention is proven.',
	},
	{
		slug: 'gyms',
		label: 'Gyms & studios',
		article: 'a gym',
		navLabel: 'Gyms & studios',
		headline: 'Recurring revenue you don’t have to chase.',
		standfirst:
			'A membership is a subscription with a door attached. The engine that handles renewals and expiries is the same one that handles a running bill.',
		pains: [
			{
				title: 'Renewals chased on WhatsApp',
				body: 'Plans carry their own expiry and renewal state, so the follow-up is a list the system produces rather than a memory you have.',
			},
			{
				title: 'Nobody knows who actually turns up',
				body: 'Class attendance is recorded against the member, which is the number that predicts churn, not how many cards you sold.',
			},
			{
				title: 'Personal training billed separately',
				body: 'Sessions, memberships and the protein shake at the counter all settle through one till and one report.',
			},
			{
				title: 'Two branches, two spreadsheets',
				body: 'Outlets roll up. Consolidated numbers across locations without exporting anything.',
			},
		],
		vocab: [
			['Operations', 'Check-ins & sessions'],
			['Catalogue', 'Plans & packages'],
			['Scheduling', 'Class timetable'],
			['Fulfilment', 'On-floor & personal training'],
		],
		spotlight: ['memberships', 'classes', 'team', 'scheduling', 'analytics', 'loyalty'],
		photo: {
			src: u('photo-1674834727149-00812f907676'),
			alt: 'Dumbbell work on the floor of a working neighbourhood gym',
			credit: 'https://unsplash.com/photos/t9bG_FOXqMA',
		},
		readiness: 'Built and working, though no real gym has put a month through it yet.',
	},
	{
		slug: 'clinics',
		label: 'Clinics',
		article: 'a clinic',
		navLabel: 'Clinics',
		headline: 'The front desk, without the register.',
		standfirst:
			'Consultations, procedures and pharmacy all bill differently and all have to end up on one invoice. That is an ordering problem, and it is already solved.',
		pains: [
			{
				title: 'Consultation and pharmacy bill separately',
				body: 'One visit, one invoice, correct tax on each line, including the items that are taxed differently.',
			},
			{
				title: 'The appointment book is a book',
				body: 'Slots are held per practitioner with real durations, and the front desk sees the whole day at once.',
			},
			{
				title: 'Patient data with no governance',
				body: 'Personal data is encrypted at field level with erasure, export and consent already built, because DPDPA is not optional.',
			},
			{
				title: 'Stock that expires',
				body: 'Consumables and medicines run through the same inventory as everything else, with reorder points that account for what you actually use.',
			},
		],
		vocab: [
			['Operations', 'Visits & procedures'],
			['Catalogue', 'Consultations & pharmacy'],
			['Scheduling', 'Practitioner slots'],
			['Fulfilment', 'In-clinic & follow-up'],
		],
		spotlight: ['appointments', 'services', 'inventory', 'customers', 'expenses', 'analytics'],
		photo: {
			src: u('photo-1778151270886-f227700b0eba'),
			alt: 'A small clinic reception desk, screen on, chairs waiting',
			credit: 'https://unsplash.com/photos/bdeLBIPYUrE',
		},
		readiness: 'Adapter and modules built. Compliance work done; clinical workflows are not.',
	},
];

export const getVertical = (slug: string) => VERTICALS.find((v) => v.slug === slug);
