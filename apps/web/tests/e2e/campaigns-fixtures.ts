import { createHmac, hkdfSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { member, owner, type Owner } from './catalog-fixtures';
import { addCustomer, mobile, paidOrder, recordConsent, type Guest } from './customers-fixtures';
import { seedFinanceMenu, type FinanceMenu } from './finance-fixtures';
import { enableFeature } from './loyalty-fixtures';
import { grantFeatures } from './support';
import { proPlan } from './team-fixtures';

/**
 * Customers phase C setup through the real API (customers-brief §12.3): a cafe
 * with campaigns switched on, the widest email window (08:00-22:00), a postal
 * address, and five guests that cover every audience reason:
 *  - Asha and Meera: email + consent → receive;
 *  - Ravi: email, no consent;
 *  - Kabir: no email;
 *  - Nisha: email + consent, then withdrawn by staff.
 * The API runs with MAIL_DELIVERY=off, so nothing is ever delivered.
 */

const base = (host: Owner) => `/api/v1/business/${host.business.id}`;

export interface CampaignsFixture {
  host: Owner;
  menu: FinanceMenu;
  asha: Guest;
  meera: Guest;
  ravi: Guest;
  kabir: Guest;
  nisha: Guest;
  segmentId: string;
  manager: { email: string; name: string };
}

export const CAMPAIGN_WINDOW = { start: '08:00', end: '22:00' } as const;

/** Business-time (Asia/Kolkata) minutes past midnight now. */
export function businessMinutesNow(): number {
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const h = Number(p.find((x) => x.type === 'hour')?.value);
  const m = Number(p.find((x) => x.type === 'minute')?.value);
  return h * 60 + m;
}

/** Whether "send now" is allowed right now under {@link CAMPAIGN_WINDOW}. */
export function insideCampaignWindow(): boolean {
  const m = businessMinutesNow();
  return m >= 8 * 60 + 5 && m < 22 * 60 - 10;
}

export async function campaignSettings(host: Owner, patch: Record<string, unknown> = {}) {
  await host.call('PUT', `${base(host)}/campaigns/settings`, {
    sendWindow: CAMPAIGN_WINDOW,
    frequencyCap: { count: 2, days: 7 },
    dailyCap: 2000,
    fromName: host.business.name,
    postalAddress: '12 MG Road, Indiranagar, Bengaluru 560038',
    ...patch,
  });
}

export async function createCampaign(
  host: Owner,
  body: { name: string; subject: string; body: string; segmentId?: string },
): Promise<string> {
  const r = await host.call<{ campaign: { id: string } }>('POST', `${base(host)}/campaigns`, body);
  return r.campaign.id;
}

export async function withdrawConsent(host: Owner, customerId: string): Promise<void> {
  await host.call('POST', `${base(host)}/customers/${customerId}/consents`, {
    channel: 'email',
    state: 'withdrawn',
    source: 'staff_in_person',
  });
}

export async function campaignsFixture(
  tag: string,
  name = 'QA Letters Cafe',
): Promise<CampaignsFixture> {
  const host = await owner(tag, name);
  await grantFeatures(host.business.id, ['menu', 'pos', 'orders', 'team']);
  await proPlan(host);
  await enableFeature(host, 'campaigns');
  await campaignSettings(host);
  const menu = await seedFinanceMenu(host);

  const asha = await addCustomer(host, {
    name: 'Asha Rao',
    phone: mobile('3210'),
    email: `asha.${tag}@example.in`,
    tags: ['Regular'],
  });
  const meera = await addCustomer(host, {
    name: 'Meera Iyer',
    phone: mobile('9082'),
    email: `meera.${tag}@example.in`,
    tags: ['Regular'],
  });
  const ravi = await addCustomer(host, {
    name: 'Ravi Kumar',
    phone: mobile('4417'),
    email: `ravi.${tag}@example.in`,
    tags: ['Regular'],
  });
  const kabir = await addCustomer(host, { name: 'Kabir Shah', phone: mobile('1200') });
  const nisha = await addCustomer(host, {
    name: 'Nisha Menon',
    phone: mobile('5521'),
    email: `nisha.${tag}@example.in`,
  });
  await recordConsent(host, asha.id);
  await recordConsent(host, meera.id);
  await recordConsent(host, nisha.id);
  await withdrawConsent(host, nisha.id);
  await paidOrder(host, asha.id, menu.thali, 280, 2);
  await paidOrder(host, meera.id, menu.paneer, 260);
  await paidOrder(host, ravi.id, menu.chai, 40, 2);

  const seg = await host.call<{ segment: { id: string } }>(
    'POST',
    `${base(host)}/customers/segments`,
    {
      name: 'Regulars',
      rules: { tags: ['Regular'], minOrders: 1 },
    },
  );
  const manager = await member(host, `${tag}-mgr`, 'manager');
  return { host, menu, asha, meera, ravi, kabir, nisha, segmentId: seg.segment.id, manager };
}

function blindIndexKey(): string | null {
  if (process.env.BLIND_INDEX_KEY) return process.env.BLIND_INDEX_KEY;
  const file = join(homedir(), '.ocopus-dev-blind-index-key');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
}

/**
 * Test-only: the unsubscribe token the API puts in a campaign email (the
 * email itself is never delivered with MAIL_DELIVERY=off). Mirrors
 * `apps/api/src/lib/customers/unsubscribe-token.ts` with the dev key.
 */
export function unsubscribeToken(
  restaurantId: string,
  customerId: string,
  campaignId: string | null,
): string {
  const explicit = process.env.UNSUBSCRIBE_TOKEN_KEY;
  const blind = blindIndexKey();
  const key =
    explicit && explicit.length >= 16
      ? Buffer.from(explicit, 'utf8')
      : blind && blind.length >= 16
        ? Buffer.from(
            hkdfSync(
              'sha256',
              Buffer.from(blind, 'utf8'),
              Buffer.alloc(0),
              'unsubscribe-token-v1',
              32,
            ),
          )
        : Buffer.from('ocopus-dev-unsubscribe-key-not-for-production', 'utf8');
  const body = Buffer.from(
    [restaurantId, customerId, 'email', campaignId ?? '-'].join('.'),
    'utf8',
  ).toString('base64url');
  const mac = createHmac('sha256', key).update(`v1.${body}`).digest('base64url');
  return `v1.${body}.${mac}`;
}

/** Recipient status counts for a campaign, straight from the table. */
export async function recipientCounts(campaignId: string): Promise<Record<string, number>> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const r = await client.query<{ status: string; n: string }>(
      'select status, count(*) as n from campaign_recipients where campaign_id = $1 group by status',
      [campaignId],
    );
    return Object.fromEntries(r.rows.map((x) => [x.status, Number(x.n)]));
  } finally {
    await client.end();
  }
}
