/**
 * Module catalogue for the marketing site.
 *
 * Mirrors `frontend/src/lib/config/pricing.ts` → MODULE_CATALOGUE, which in turn
 * mirrors `backend/src/modules/business/config/feature-registry.ts`.
 *
 * DELIBERATELY NO PRICES. Per-module pricing is marked PROVISIONAL and "do not
 * launch on them" in docs/PRICING-MODEL.md. If a slug is added to the registry,
 * add it here too.
 */

export type ModuleGroup = 'selling' | 'operations' | 'growth' | 'platform';

export const GROUP_LABELS: Record<ModuleGroup, string> = {
	selling: 'Selling',
	operations: 'Operations',
	growth: 'Growth',
	platform: 'Platform',
};

export const GROUP_BLURB: Record<ModuleGroup, string> = {
	selling: 'Taking money, in every way your customers want to give it to you.',
	operations: 'The parts of the day that happen behind the counter.',
	growth: 'Knowing what worked, and getting people to come back.',
	platform: 'For groups that need to plug ocopus into something else.',
};

export interface ModuleEntry {
	slug: string;
	name: string;
	/** One line, benefit-first. What it does for the owner, not what it is. */
	description: string;
	group: ModuleGroup;
	/** Always on, never billed separately, never disabled. */
	core?: boolean;
	/** Vertical slugs this is specific to; omit when it applies to all. */
	only?: string[];
}

export const MODULES: ModuleEntry[] = [
	// --- Core ---------------------------------------------------------------
	{
		slug: 'pos',
		name: 'POS',
		description:
			'Ring up a sale on any device. Keeps working when the internet does not, and syncs when it comes back.',
		group: 'selling',
		core: true,
	},
	{
		slug: 'orders',
		name: 'Orders',
		description:
			'Every order in one queue (counter, table, QR, delivery), from first tap to settled bill.',
		group: 'selling',
		core: true,
	},
	{
		slug: 'customers',
		name: 'Customers',
		description: 'Who buys what, how often, and how much they are worth to you.',
		group: 'selling',
		core: true,
	},

	// --- Selling ------------------------------------------------------------
	{
		slug: 'menu',
		name: 'Menu & catalogue',
		description:
			'Items, variants and prices that stay in sync across the counter, the QR page and every outlet.',
		group: 'selling',
	},
	{
		slug: 'tables',
		name: 'Tables',
		description: 'Floor plan, table state and a running bill per seat. Split it or merge it.',
		group: 'selling',
		only: ['restaurants'],
	},
	{
		slug: 'qr-ordering',
		name: 'QR ordering',
		description:
			'Diners scan, browse and order without waiting for anyone. Your own branded page, not an aggregator’s.',
		group: 'selling',
		only: ['restaurants'],
	},
	{
		slug: 'reservations',
		name: 'Reservations',
		description: 'Take bookings and hold tables without the diary by the till.',
		group: 'selling',
		only: ['restaurants'],
	},
	{
		slug: 'delivery',
		name: 'Delivery',
		description: 'Dispatch, assign riders and track an order to the door.',
		group: 'selling',
		only: ['restaurants'],
	},
	{
		slug: 'appointments',
		name: 'Appointments',
		description: 'Book slots against a named staff member so the same half hour cannot be sold twice.',
		group: 'selling',
		only: ['salons', 'clinics'],
	},
	{
		slug: 'services',
		name: 'Services',
		description: 'A service list with real durations and per-staff pricing.',
		group: 'selling',
		only: ['salons', 'clinics'],
	},
	{
		slug: 'memberships',
		name: 'Memberships',
		description: 'Recurring plans, renewals and expiries you do not have to chase by hand.',
		group: 'selling',
		only: ['gyms'],
	},
	{
		slug: 'classes',
		name: 'Classes',
		description: 'Schedule classes and track who actually turned up.',
		group: 'selling',
		only: ['gyms'],
	},

	// --- Operations ---------------------------------------------------------
	{
		slug: 'kds',
		name: 'Kitchen display',
		description: 'Route each ticket to the right station and stop printing paper KOTs.',
		group: 'operations',
		only: ['restaurants'],
	},
	{
		slug: 'inventory',
		name: 'Inventory',
		description:
			'Stock, suppliers and purchase orders. Every sale deducts stock atomically, so the count is the count.',
		group: 'operations',
	},
	{
		slug: 'expenses',
		name: 'Expenses',
		description: 'Log spend against categories so the margin you see is the margin you have.',
		group: 'operations',
	},
	{
		slug: 'team',
		name: 'Team',
		description: 'Staff accounts, roles and permissions, set per outlet.',
		group: 'operations',
	},
	{
		slug: 'scheduling',
		name: 'Scheduling',
		description: 'Build the rota and see what it costs in labour before you publish it.',
		group: 'operations',
	},

	// --- Growth -------------------------------------------------------------
	{
		slug: 'analytics',
		name: 'Analytics',
		description: 'Sales, peak hours, and which items actually make money rather than just sell.',
		group: 'growth',
	},
	{
		slug: 'loyalty',
		name: 'Loyalty',
		description: 'Points, tiers and referrals that bring people back without a discount war.',
		group: 'growth',
	},

	// --- Platform -----------------------------------------------------------
	{
		slug: 'api',
		name: 'API access',
		description: 'Build your own integrations against your own data.',
		group: 'platform',
	},
	{
		slug: 'white-label',
		name: 'White label',
		description: 'Your branding end to end, ours nowhere.',
		group: 'platform',
	},
];

export const CORE_MODULES = MODULES.filter((m) => m.core);
export const ADDON_MODULES = MODULES.filter((m) => !m.core);

export const modulesInGroup = (g: ModuleGroup) => MODULES.filter((m) => m.group === g);

export const modulesForVertical = (vertical: string) =>
	MODULES.filter((m) => !m.only || m.only.includes(vertical));

export const GROUP_ORDER: ModuleGroup[] = ['selling', 'operations', 'growth', 'platform'];
