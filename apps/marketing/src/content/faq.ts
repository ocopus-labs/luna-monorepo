/**
 * "Questions owners ask us first" (marketing-brief §1.3). Every answer is
 * backed by shipped code or says plainly that it isn't built. This file is
 * the only place WhatsApp, SMS or offline use may be mentioned, and only to
 * say "not yet" (test/claims.test.ts checks that).
 */

import { enterpriseAnchor } from '@ocopus/domain';
import { money } from '../lib/price-format';
import { assistantSentences, devicesSentence, tierPhrase, tierSentence, type PlanFact } from '../lib/pricing';

/** The published Enterprise anchor (RX-52), one constant in `@ocopus/domain`. */
const ENT = enterpriseAnchor();

export interface FaqItem {
  /** Stable, low-cardinality id for the `faq_open` event. */
  readonly id: string;
  readonly q: string;
  readonly a: readonly string[];
}

export function objections(opts: { trialDays: number | null; trialPlan?: string }): FaqItem[] {
  const trial = opts.trialDays
    ? `${opts.trialPlan ?? 'Pro'} is free for ${opts.trialDays} days on your first outlet, with no card.`
    : 'Start on the Free plan, with no card.';
  return [
    {
      id: 'gst',
      q: 'Will the GST be right?',
      a: [
        'Each line is taxed at its own rate, split into CGST and SGST. A restaurant bill is taxed where the meal is served, so it is CGST and SGST even for a guest from another state. Every refund issues a credit note, and invoice numbers run per outlet.',
        "The GST page shows the month's return (B2B, B2CL, B2CS and the HSN/SAC summary) from your invoices. Export it to CSV on any plan.",
        `Tally, Zoho Books, QuickBooks and Xero files are ${tierPhrase('accounting-integrations')}.`,
      ],
    },
    {
      id: 'upi',
      q: 'My customers pay by UPI.',
      a: [
        'Cash, card, UPI or split, on one bill. Show your UPI QR on the payment screen at the counter.',
        'For online payments, connect your own Razorpay or Stripe account. The money goes straight to you, so we take no cut of your sales.',
      ],
    },
    {
      id: 'switching',
      q: 'Switching from my current POS is a pain.',
      a: [
        'Setup is a checklist: menu, tables, payments and GST. Start from a menu template or import your items.',
        'Run it next to your current system or billing book during the trial. Nothing is locked in, and your data exports to CSV.',
      ],
    },
    {
      id: 'internet',
      q: 'What if the internet drops?',
      a: [
        'It runs in the browser and needs a connection. A phone hotspot keeps the counter running.',
        "Taking orders without a connection isn't built yet. We'll say so here when it is.",
      ],
    },
    {
      id: 'staff',
      q: "My staff won't learn new software.",
      a: [
        'Staff see what they need and no money figures; managers approve voids and refunds.',
        'Photo tiles, category chips and big touch targets at the counter, with keyboard shortcuts for the fast hands.',
      ],
    },
    {
      id: 'hardware',
      q: 'Do I need to buy hardware?',
      a: [
        'No. Use the phone, tablet or laptop you have. The kitchen screen is any TV or tablet with a browser.',
        'Print kitchen tickets and bills from the browser.',
      ],
    },
    {
      id: 'whatsapp',
      q: 'Can it send bills on WhatsApp?',
      a: ['Not yet. Bills print or go by email. WhatsApp and SMS bills aren’t built.'],
    },
    {
      id: 'price',
      q: "It'll be expensive, with hidden costs.",
      a: [
        `${trial} After that you stay on Free, with its limits shown on the pricing page, unless you choose a plan.`,
        'Prices are shown before GST and billed monthly; yearly prices are shown for comparison until yearly billing opens. Upgrade any time; a downgrade takes effect at renewal.',
      ],
    },
    {
      id: 'data',
      q: "Is my customers' data safe?",
      a: [
        'Customer phone numbers and emails are encrypted and masked in staff lists, and every profile view is logged.',
        "Consent is recorded per channel, under India's DPDP Act. Two-factor sign-in is available for your team.",
      ],
    },
    {
      id: 'outlets',
      q: 'I have more than one outlet.',
      a: [
        'Each outlet is its own business, with its own menu, staff and plan. Switch between them in one account.',
        `For a group or a chain, Enterprise is from ${money(ENT.monthly, ENT.currency)} per outlet a month plus GST, or ${money(ENT.yearly, ENT.currency)} a year (${ENT.yearlyMonths} × monthly). From ${ENT.customFromOutlets} outlets the price is set with you. Email us.`,
      ],
    },
  ];
}

/** Guest-page features named in the Free page answer, in owners' words. */
const GUEST_FEATURES: Readonly<Record<string, string>> = {
  'online-ordering': 'online ordering',
  'qr-ordering': 'QR ordering at the table',
  'online-bookings': 'online table bookings',
  reviews: 'guest reviews',
};

/**
 * The pricing page's questions; also collected on /faq. Every limit is read
 * from the plans snapshot (`facts`) and every "on Starter and above" from
 * the feature registry, so the answers move with the plans. With no snapshot
 * the limit answers point at the plan cards instead of guessing.
 */
export function pricingFaq(trial: { days: number; plan: string } | null, facts: readonly PlanFact[] | null = null): FaqItem[] {
  const devices = devicesSentence(facts);
  const assistant = assistantSentences(facts, trial?.plan ?? null);
  return [
    {
      id: 'trial',
      q: 'Who gets the free trial?',
      a: trial
        ? [`${trial.plan} is free for ${trial.days} days on your first outlet, with no card. It’s one trial per owner; a returning owner starts on Free.`]
        : ['Trials are off right now. Start on the Free plan, with no card.'],
    },
    { id: 'after-trial', q: 'What happens when the trial ends?', a: ['You move to Free, with its limits, unless you choose a plan.'] },
    {
      id: 'free-page',
      q: 'Can guests order from my page on Free?',
      a: [
        'No. On Free your guest page shows your menu, hours and contact details, and guests order at the counter.',
        tierSentence(Object.keys(GUEST_FEATURES), GUEST_FEATURES),
      ],
    },
    {
      id: 'devices',
      q: 'What counts as a device?',
      a: [
        'A till, kitchen screen or waiter phone that a manager pairs to the outlet in the Android or Windows app. Signing in from a browser, or on your own phone, doesn’t count.',
        devices ?? 'Each plan card shows how many paired devices it includes.',
      ],
    },
    {
      id: 'assistant',
      q: 'Is the assistant included?',
      a: assistant ?? [`${tierSentence(['ai-assistant'], { 'ai-assistant': 'the assistant' })} Each plan card shows its messages a month.`],
    },
    { id: 'gst-invoice', q: 'Do I get a GST invoice?', a: ['Yes. Add your GSTIN in billing and the invoice carries it.'] },
    { id: 'change-plan', q: 'Can I change plans?', a: ['Upgrades take effect straight away and are prorated. A downgrade takes effect at your next renewal.'] },
    { id: 'failed-payment', q: 'What if a payment fails?', a: ['You get 7 days of grace to update your payment method before the plan changes.'] },
    { id: 'outlets', q: 'I have more than one outlet.', a: ['Each outlet is its own business with its own plan. Switch between them in one account.'] },
    { id: 'cut', q: 'Do you take a cut of my sales?', a: ['No. Online payments go through your own Razorpay or Stripe account, straight to you.'] },
  ];
}
