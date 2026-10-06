export interface QA {
	q: string;
	a: string;
}

/**
 * Voice rules for this file, because they are easy to lose:
 * first person singular, no em-dashes, and never the "not X, it's Y" frame.
 * Answer the question, then stop. Do not land every answer on a neat closer.
 */
export const FAQ: QA[] = [
	{
		q: 'Is this actually built, or is it a landing page for an idea?',
		a: 'It is built. Billing that keeps working when the internet drops, stock that comes off as you sell, GST invoices your CA can actually file, loyalty, delivery, and one view across several outlets if you have them. The gap is that no shop apart from mine has run a full month of real money through it.',
	},
	{
		q: 'What does being a design partner cost me?',
		a: 'Nothing while the programme runs. I want honest feedback most weeks and one shift where I can stand at your counter and watch. You can walk away whenever you like and take your data with you.',
	},
	{
		q: 'What happens if you give up in a year?',
		a: 'You should ask that of any small vendor, and I would rather you ask it now. Everything exports in formats other software can read: menu, customers, orders, invoices, stock. If I stop, you are not stuck holding a file only my software can open.',
	},
	{
		q: 'Do I have to throw out my current billing software on day one?',
		a: 'Please do not. Run ocopus on one counter or one shift beside whatever you use now, and compare the totals at closing until they agree. Switching a live restaurant over in a single afternoon is how people lose a weekend of takings.',
	},
	{
		q: 'What will it cost once the programme ends?',
		a: 'I have not set module prices yet. Picking numbers before I know which parts shops actually use is how software ends up expensive and half ignored. Partners help me set them and keep the founding rate afterwards.',
	},
	{
		q: 'Does it still work when the internet drops?',
		a: 'Billing does. The POS keeps taking orders while the line is down and syncs once it returns. Things that genuinely need a connection, like a card payment or a delivery dispatch, wait until it is back.',
	},
	{
		q: 'Can another business on the platform see my sales?',
		a: 'No. The wall between one business and the next sits in the foundation of the software rather than being remembered case by case, and an automatic check refuses to let a new version ship if that ever slips. Your customers’ phone numbers and addresses are stored scrambled, so they are unreadable even to me.',
	},
	{
		q: 'You mention an assistant. Can I use it today?',
		a: 'No, and I want to be clear about that. It is the next thing I build once the first shops are running, and it exists because everything in ocopus already sits in one place. Partners get it first and get to decide what it should handle before anyone else does.',
	},
	{
		q: 'I run one small shop. Am I too small?',
		a: 'You are the size I am looking for. I would rather work with ten independent owners than one chain with a procurement process, because you can tell me on Tuesday that something is broken and I can have it fixed by Friday.',
	},
];

/**
 * The honest inventory, written for a shop owner rather than an engineer.
 * Nobody buying a till cares how many database migrations exist. Every row
 * here is something an owner can picture or check. The last row stays until
 * it is wrong.
 */
export const BUILT: { item: string; detail: string; figure: string }[] = [
	{ item: 'Things you can switch on', detail: 'billing, stock, delivery, loyalty, GST', figure: '21' },
	{ item: 'Trades it runs today', detail: 'restaurants, salons, gyms, clinics', figure: '4' },
	{ item: 'Ways to take money on one bill', detail: 'UPI, card and cash, split if they ask', figure: '3' },
	{ item: 'Rupees while you are a partner', detail: 'no card, no contract', figure: '0' },
	{ item: 'Shops using it apart from mine', detail: 'which is why this page exists', figure: '0' },
];
