import { randomUUID } from 'node:crypto';
import { owner } from './catalog-fixtures';
import { db } from './admin-fixtures';

/**
 * Realistic platform-billing data for the phase C screens (pa10–pa12):
 * ten named businesses, a year of MRR ledger events telling a growth story
 * (new, expansion, contraction, churn, reactivation, a plan move), this
 * month's Dodo payments and a refund, two open reconcile findings, four
 * announcements and a month of invoiced orders for tenant sales.
 *
 * Every row it writes is tagged (`zz-seed` causes, `zzseed_` ids, `ZZS-`
 * order numbers) and `clearRevenueSeed()` deletes exactly those rows, so
 * the dev DB goes back to how it was. The businesses themselves stay, like
 * every other e2e owner.
 */

export const SEED_TAG = 'zz-seed-pa-c';

const BUSINESSES = [
  { key: 'bombay', name: 'Bombay Canteen Bandra', avg: 9_800 },
  { key: 'social', name: 'Koramangala Social Kitchen', avg: 8_400 },
  { key: 'thirdwave', name: 'Third Wave Coffee Indiranagar', avg: 3_900 },
  { key: 'toit', name: 'Toit Brewpub', avg: 11_200 },
  { key: 'karims', name: 'Karim’s Jama Masjid', avg: 6_100 },
  { key: 'paragon', name: 'Paragon Kozhikode', avg: 7_300 },
  { key: 'mainland', name: 'Mainland China Powai', avg: 10_400 },
  { key: 'chai', name: 'Chai Point HSR Layout', avg: 2_200 },
  { key: 'saravana', name: 'Saravana Bhavan T. Nagar', avg: 5_600 },
  { key: 'arabian', name: 'Arabian Nights Deira', avg: 640, currency: 'AED', timezone: 'Asia/Dubai' },
] as const;
type Key = (typeof BUSINESSES)[number]['key'];

export interface RevenueSeed {
  ids: Record<Key, string>;
  names: Record<Key, string>;
}

const ist = (d: string, t = '11:00') => new Date(`${d}T${t}:00+05:30`);

export async function seedRevenue(): Promise<RevenueSeed> {
  const ids = {} as Record<Key, string>;
  const names = {} as Record<Key, string>;
  for (const b of BUSINESSES) {
    const o = await owner(`pa-c-${b.key}`, b.name);
    ids[b.key] = o.business.id;
    names[b.key] = b.name;
  }
  await db(async (c) => {
    // Arabian Nights is a Dubai outlet: its own currency and day.
    await c.query(`update restaurants set currency = 'AED', timezone = 'Asia/Dubai' where id = $1`, [
      ids.arabian,
    ]);
    const plans = (
      await c.query(`select id, slug, price_monthly from subscription_plans where status = 'active'`)
    ).rows as { id: string; slug: string; price_monthly: string }[];
    const paise = (slug: string, fallback: number) => {
      const p = plans.find((x) => x.slug === slug);
      return p ? Math.round(Number(p.price_monthly) * 100) : fallback;
    };
    const planId = (slug: string) => plans.find((x) => x.slug === slug)?.id ?? plans[0]!.id;
    const PRO = paise('pro', 249_900);
    const ENT = paise('enterprise', 849_900);
    const PRO_DISC = Math.round(PRO * 0.8); // a 20 % retention discount

    // Historical Dodo rows (closed), so plan names and reconcile findings
    // have a subscription to point at. Never live: the businesses' own live
    // rows are untouched.
    const subOf = {} as Record<Key, string>;
    for (const b of BUSINESSES) {
      const id = `zzseed-sub-${b.key}`;
      subOf[b.key] = id;
      const owner = (await c.query(`select owner_id from restaurants where id = $1`, [ids[b.key]]))
        .rows[0].owner_id as string;
      const slug = ['toit', 'mainland', 'bombay', 'saravana'].includes(b.key) ? 'enterprise' : 'pro';
      await c.query(
        `insert into subscriptions (id, restaurant_id, billing_user_id, plan_id, status, source, billing_interval,
           recurring_amount_paise, currency, dodo_subscription_id, ended_at, canceled_at, created_at, updated_at)
         values ($1,$2,$3,$4,'canceled','dodo','month',$5,'INR',$6, now(), now(), now() - interval '300 days', now())`,
        [id, ids[b.key], owner, planId(slug), slug === 'enterprise' ? ENT : PRO, `zzseed_${b.key}`],
      );
    }

    const events: Array<[Key, number, Date, string?]> = [
      ['bombay', PRO, ist('2025-11-06')],
      ['social', PRO, ist('2025-12-02')],
      ['thirdwave', PRO, ist('2026-01-14')],
      ['toit', ENT, ist('2026-02-09')],
      ['bombay', ENT, ist('2026-03-03')],
      ['karims', PRO, ist('2026-03-21')],
      ['paragon', PRO, ist('2026-04-11')],
      ['mainland', ENT, ist('2026-05-08')],
      ['thirdwave', 0, ist('2026-06-18'), 'subscription.cancelled'],
      ['chai', PRO, ist('2026-07-04')],
      ['thirdwave', PRO, ist('2026-08-12')],
      ['toit', PRO, ist('2026-09-15'), 'subscription.plan_changed'],
      ['saravana', PRO, ist('2026-09-22')],
      ['karims', 0, ist('2026-10-03'), 'subscription.cancelled'],
      ['saravana', ENT, ist('2026-10-06'), 'subscription.plan_changed'],
      ['social', PRO_DISC, ist('2026-10-07'), 'subscription.updated'],
      ['arabian', PRO, ist('2026-10-08')],
    ];
    const last = new Map<Key, number>();
    const paid = new Set<Key>();
    for (const [k, after, at, cause] of events) {
      const before = last.get(k) ?? 0;
      const kind =
        before === 0 ? (paid.has(k) ? 'reactivation' : 'new') : after === 0 ? 'churn' : after > before ? 'expansion' : 'contraction';
      await c.query(
        `insert into subscription_mrr_events (id, restaurant_id, subscription_id, kind, mrr_before_paise, mrr_after_paise,
           currency, occurred_at, cause, backfill, created_at)
         values ($1,$2,$3,$4,$5,$6,'INR',$7,$8,false,$7)`,
        [randomUUID(), ids[k], subOf[k], kind, before, after, at, `${SEED_TAG}:${cause ?? 'subscription.active'}`],
      );
      last.set(k, after);
      if (after > 0) paid.add(k);
    }

    // This month's renewals (incl. 18 % GST) and one refund.
    let n = 0;
    for (const [k, mrr] of last) {
      if (mrr <= 0) continue;
      n++;
      const tax = Math.round(mrr * 0.18);
      await c.query(
        `insert into subscription_payments (id, dodo_payment_id, restaurant_id, subscription_id, status, amount_paise,
           tax_paise, currency, paid_at, created_at, updated_at)
         values ($1,$2,$3,$4,'succeeded',$5,$6,'INR',$7,$7,now())`,
        [randomUUID(), `zzseed_pay_${k}`, ids[k], subOf[k], mrr + tax, tax, ist(`2026-10-0${1 + (n % 9)}`, '09:30')],
      );
    }
    const karimsPay = randomUUID();
    await c.query(
      `insert into subscription_payments (id, dodo_payment_id, restaurant_id, subscription_id, status, amount_paise,
         tax_paise, currency, paid_at, created_at, updated_at)
       values ($1,'zzseed_pay_karims_sep',$2,$3,'succeeded',$4,$5,'INR',$6,$6,now())`,
      [karimsPay, ids.karims, subOf.karims, PRO + Math.round(PRO * 0.18), Math.round(PRO * 0.18), ist('2026-09-21', '09:30')],
    );
    await c.query(
      `insert into subscription_refunds (id, dodo_refund_id, dodo_payment_id, payment_id, restaurant_id, amount_paise,
         currency, refunded_at)
       values ($1,'zzseed_ref_karims','zzseed_pay_karims_sep',$2,$3,$4,'INR',$5)`,
      [randomUUID(), karimsPay, ids.karims, Math.round((PRO + Math.round(PRO * 0.18)) / 2), ist('2026-10-04', '16:00')],
    );

    // Two open reconcile findings.
    await c.query(
      `insert into billing_drifts (id, subscription_id, restaurant_id, dodo_subscription_id, field, ours, theirs,
         first_seen_at, last_seen_at)
       values ($1,$2,$3,'zzseed_toit','amount',$4,$5, now() - interval '1 day', now()),
              ($6,$7,$8,'zzseed_chai','cancel_at_period_end','false','true', now() - interval '3 hours', now())`,
      [
        randomUUID(),
        subOf.toit,
        ids.toit,
        `INR ${(PRO / 100).toFixed(2)}`,
        `INR ${(ENT / 100).toFixed(2)}`,
        randomUUID(),
        subOf.chai,
        ids.chai,
      ],
    );

    // A month of invoiced orders; the last day dense, for the hourly chart.
    const now = Date.now();
    let seq = 0;
    for (const b of BUSINESSES) {
      const currency = 'currency' in b ? b.currency : 'INR';
      for (let i = 0; i < 42; i++) {
        seq++;
        const ageMs =
          i < 14 ? Math.floor(((i * 37) % 23) * 3_600_000 + ((i * 7) % 50) * 60_000) : (1 + ((i * 13) % 29)) * 86_400_000;
        const at = new Date(now - ageMs - 60_000);
        const total = Math.round(b.avg * (0.55 + ((i * 29) % 90) / 100));
        await c.query(
          `insert into orders (id, order_number, restaurant_id, order_type, customer_info, items, pricing, timestamps,
             status, payment_status, currency, invoiced_at, created_at, updated_at)
           values ($1,$2,$3,'dine_in','{}','[]',$4,'{}','completed','paid',$5,$6,$6,$6)`,
          [
            randomUUID(),
            `ZZS-${b.key}-${seq}`,
            ids[b.key],
            JSON.stringify({ subtotal: total, taxAmount: 0, total }),
            currency,
            at,
          ],
        );
      }
    }

    // Announcements in each state.
    const admin = (await c.query(`select id from users where role = 'super_admin' order by created_at desc limit 1`))
      .rows[0]?.id as string;
    const ann: Array<[string, string, string, string, boolean, string | null, string | null, boolean]> = [
      ['zzseed-ann-1', 'Planned maintenance on Sunday, 19 Oct', 'The app will be read-only from 02:00 to 02:30 IST while we upgrade the database. Orders already open keep working on the POS.', 'maintenance', true, null, '2026-10-19T21:00:00Z', true],
      ['zzseed-ann-2', 'Online ordering now supports table QR codes', 'Print a QR for each table from Tables → QR codes. Guests order and pay from their phone; tickets go straight to the kitchen.', 'info', true, null, null, false],
      ['zzseed-ann-3', 'New GST invoice format from 1 November', 'Invoices will show the HSN code per line. Check your menu items have one before the 1st.', 'warning', true, '2026-10-25T03:30:00Z', '2026-11-08T18:30:00Z', false],
      ['zzseed-ann-4', 'Diwali hours reminder', 'Update your opening hours for the festival week so online orders don’t arrive while you’re closed.', 'info', false, null, null, false],
    ];
    for (const [id, title, content, type, active, start, end, pinned] of ann) {
      const target = id === 'zzseed-ann-3' ? 'business_owners' : id === 'zzseed-ann-4' ? 'staff' : 'all';
      await c.query(
        `insert into announcements (id, title, content, type, target, is_active, is_pinned, publish_at, expires_at,
           created_by, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() - ($11 || ' days')::interval, now())`,
        [id, title, content, type, target, active, pinned, start, end, admin, String(ann.findIndex((a) => a[0] === id) * 2)],
      );
    }
  });
  return { ids, names };
}

/** Delete exactly what `seedRevenue` wrote (the businesses stay). */
export async function clearRevenueSeed(): Promise<void> {
  await db(async (c) => {
    await c.query(`delete from subscription_mrr_events where cause like $1`, [`${SEED_TAG}:%`]);
    await c.query(`delete from subscription_refunds where dodo_refund_id like 'zzseed_%'`);
    await c.query(`delete from subscription_payments where dodo_payment_id like 'zzseed_%'`);
    await c.query(`delete from billing_drifts where dodo_subscription_id like 'zzseed_%'`);
    await c.query(`delete from subscriptions where id like 'zzseed-sub-%'`);
    await c.query(`delete from orders where order_number like 'ZZS-%'`);
    await c.query(`delete from announcement_dismissals where announcement_id like 'zzseed-ann-%'`);
    await c.query(`delete from announcements where id like 'zzseed-ann-%'`);
  });
}
