import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { member, owner, setFeature } from '../e2e/catalog-fixtures';
import {
  campaignsFixture,
  createCampaign,
  insideCampaignWindow,
  unsubscribeToken,
  type CampaignsFixture,
} from '../e2e/campaigns-fixtures';
import { addCustomer, mobile, recordConsent } from '../e2e/customers-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Customers phase C (customers-brief §12.4,
 * cu16–cu21 as cus18–cus25) into docs/frontend/design/screens/customers, at
 * 375 / 768 / 1024 / 1280, light and dark. The API runs with
 * MAIL_DELIVERY=off: the "sent" campaign was suppressed, never delivered.
 *
 *   SHOTS=cus19 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts campaigns.shots
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/customers/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280] as const;

type Who = 'manager' | 'staff' | 'offOwner' | 'public';
interface Ctx {
  f: CampaignsFixture;
  sent: string;
  scheduled: string;
  paused: string;
  offBase: string;
  token: string;
  usedToken: string;
}
interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
}

const biz = (c: Ctx) => c.f.host.business.base;

async function toMessage(p: Page) {
  await p.getByTestId('will-receive').waitFor();
  await p.getByRole('button', { name: /^Next/ }).click();
  await p.getByRole('textbox', { name: /Campaign name/ }).fill('Diwali thali week');
  await p
    .getByRole('textbox', { name: /^Subject/ })
    .fill('The Diwali thali is back, this week only');
  await p
    .getByRole('textbox', { name: /^Message/ })
    .fill(
      'Hello from all of us at Masala Junction,\n\nOur **Diwali thali** is back from Monday to Sunday: twelve dishes, two sweets and a cup of masala chai.\n\nBook a table or just walk in. See the [full menu](https://example.com/menu).',
    );
  await p.waitForTimeout(1200);
}

const shots: Shot[] = [
  { name: 'cus18a-campaigns-list', path: (c) => `${biz(c)}/campaigns`, widths: ALL, as: 'manager' },
  {
    name: 'cus19a-composer-audience',
    path: (c) => `${biz(c)}/campaigns/new`,
    widths: ALL,
    as: 'manager',
    act: async (p) => {
      await p.getByTestId('will-receive').waitFor();
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'cus19b-composer-segment',
    path: (c) => `${biz(c)}/campaigns/new?segment=${c.f.segmentId}`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await p.getByTestId('will-receive').waitFor();
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'cus19c-composer-message',
    path: (c) => `${biz(c)}/campaigns/new`,
    widths: [375, 768, 1024, 1280],
    as: 'manager',
    act: toMessage,
  },
  {
    name: 'cus20a-composer-review-schedule',
    path: (c) => `${biz(c)}/campaigns/new`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await toMessage(p);
      await p.getByRole('button', { name: /^Next/ }).click();
      await p.getByRole('radio', { name: /Schedule/ }).click();
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'cus20b-composer-confirm',
    path: (c) => `${biz(c)}/campaigns/new`,
    widths: [375, 1280],
    as: 'manager',
    act: async (p) => {
      await toMessage(p);
      await p.getByRole('button', { name: /^Next/ }).click();
      await p.getByRole('button', { name: /^(Send|Schedule)$/ }).click();
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'cus21a-campaign-sent',
    path: (c) => `${biz(c)}/campaigns/${c.sent}`,
    widths: [375, 1024, 1280],
    as: 'manager',
  },
  {
    name: 'cus21b-campaign-scheduled',
    path: (c) => `${biz(c)}/campaigns/${c.scheduled}`,
    widths: [375, 1280],
    as: 'manager',
  },
  {
    name: 'cus21c-campaign-paused',
    path: (c) => `${biz(c)}/campaigns/${c.paused}`,
    widths: [375, 1280],
    as: 'manager',
  },
  {
    name: 'cus22a-segments-list',
    path: (c) => `${biz(c)}/campaigns/segments`,
    widths: [375, 768, 1280],
    as: 'manager',
  },
  {
    name: 'cus22b-segment-builder',
    path: (c) => `${biz(c)}/campaigns/segments`,
    widths: [375, 768, 1280],
    as: 'manager',
    act: async (p) => {
      await p
        .getByRole('button', { name: /New segment/ })
        .filter({ visible: true })
        .first()
        .click();
      const d = p.getByRole('dialog').last();
      await d.getByRole('textbox', { name: /^Name/ }).fill('Weekend regulars');
      for (const rule of ['Orders', 'Spend', 'Last visit']) {
        await d.getByRole('button', { name: /Add rule/ }).click();
        await p.getByRole('menuitem', { name: rule }).click();
      }
      await d.getByRole('textbox', { name: /many orders/ }).fill('1');
      await d.getByRole('textbox', { name: /Spent at least/ }).fill('100');
      await p.waitForTimeout(1400);
    },
  },
  {
    name: 'cus23-sending-settings',
    path: (c) => `${biz(c)}/campaigns/settings`,
    widths: [375, 768, 1280],
    as: 'manager',
  },
  {
    name: 'cus24a-unsubscribe-confirm',
    path: (c) => `/unsubscribe/${c.token}`,
    widths: [375, 768, 1280],
    as: 'public',
  },
  {
    name: 'cus24b-unsubscribe-done',
    path: (c) => `/unsubscribe/${c.token}`,
    widths: [375, 768],
    as: 'public',
    act: async (p) => {
      await p.route('**/api/v1/public/unsubscribe/**', (r) =>
        r.request().method() === 'POST'
          ? r.fulfill({
              json: {
                businessName: 'Masala Junction',
                emailMasked: 'm•••@example.in',
                state: 'unsubscribed',
                alreadyUnsubscribed: false,
              },
            })
          : r.continue(),
      );
      await p.getByRole('button', { name: 'Unsubscribe' }).click();
      await p.getByRole('heading', { name: /unsubscribed/ }).waitFor();
    },
  },
  {
    name: 'cus24c-unsubscribe-already',
    path: (c) => `/unsubscribe/${c.usedToken}`,
    widths: [375, 768],
    as: 'public',
  },
  {
    name: 'cus24d-unsubscribe-invalid',
    path: () => '/unsubscribe/v1.bm90LWEtdG9rZW4.AAAA',
    widths: [375, 768],
    as: 'public',
  },
  {
    name: 'cus25a-campaigns-feature-off',
    path: (c) => `${c.offBase}/campaigns`,
    widths: [375, 1280],
    as: 'offOwner',
  },
  {
    name: 'cus25b-campaigns-staff-forbidden',
    path: (c) => `${biz(c)}/campaigns`,
    widths: [375, 1280],
    as: 'staff',
  },
];

async function login(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 6) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

async function shoot(browser: Browser, list: Shot[], ctx: Ctx, email: string | null) {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  if (email) await login(page, email);
  for (const shot of list) {
    for (const width of shot.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path(ctx));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        try {
          await shot.act?.(page, ctx);
        } catch (error) {
          console.warn(
            `${shot.name} @${width}: ${String(error).split('\n').slice(0, 4).join(' | ')}`,
          );
        }
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${ROOT}${shot.name}-${width}-${theme}.png` });
        await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
  }
  await context.close();
}

/** Tomorrow in the business zone, as YYYY-MM-DD. */
function tomorrow(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date(Date.now() + 86_400_000),
  );
}

test('campaigns screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  // Phase C shots only (cus18–cus29); phases A and B are kept.
  if (!only)
    for (const f of readdirSync(ROOT))
      if (/^cus(1[89]|2\d)/.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);

  const f = await campaignsFixture(`shots-cmp-${Date.now()}`, 'Masala Junction');
  const base = `/api/v1/business/${f.host.business.id}`;
  const names = [
    'Kavya Reddy',
    'Rohan Gupta',
    'Sana Qureshi',
    'Dev Malhotra',
    'Isha Kapoor',
    'Arjun Nair',
  ];
  for (const [i, n] of names.entries()) {
    const g = await addCustomer(f.host, {
      name: n,
      phone: mobile(String(3300 + i)),
      email: `${n.split(' ')[0]!.toLowerCase()}.${Date.now()}@example.in`,
      tags: i % 2 ? ['Regular'] : [],
    });
    if (i < 5) await recordConsent(f.host, g.id);
  }

  const sent = await createCampaign(f.host, {
    name: 'Navratri specials',
    subject: 'Nine nights, nine thalis',
    body: 'Join us for **Navratri**: a new thali every night.',
  });
  // Send now only works inside the window; outside it the "sent" shot shows a draft.
  if (insideCampaignWindow()) {
    await f.host.call('POST', `${base}/campaigns/${sent}/send`, {
      idempotencyKey: `shots-${Date.now()}-a`,
    });
  }
  const paused = await createCampaign(f.host, {
    name: 'New menu launch',
    subject: 'Twelve new dishes',
    body: 'Our autumn menu is here.',
  });
  await f.host.call('POST', `${base}/campaigns/${paused}/send`, {
    idempotencyKey: `shots-${Date.now()}-c`,
    sendAt: `${tomorrow()}T11:00`,
  });
  await setFeature(f.host, 'campaigns', false);
  await setFeature(f.host, 'campaigns', true);
  const scheduled = await createCampaign(f.host, {
    name: 'Weekend brunch',
    subject: 'Brunch is on this Sunday',
    body: 'Masala dosa, filter coffee and fresh juice from 10:00.',
    segmentId: f.segmentId,
  });
  await f.host.call('POST', `${base}/campaigns/${scheduled}/send`, {
    idempotencyKey: `shots-${Date.now()}-b`,
    sendAt: `${tomorrow()}T18:00`,
  });
  await createCampaign(f.host, {
    name: 'Monsoon specials',
    subject: 'Pakoras and chai, all week',
    body: 'Rainy days call for pakoras.',
  });
  await new Promise((r) => setTimeout(r, 4000));

  const staff = await member(f.host, `shots-cmp-staff-${Date.now()}`, 'staff');
  const off = await owner(`shots-cmp-off-${Date.now()}`, 'Chai Corner');
  const usedToken = unsubscribeToken(f.host.business.id, f.nisha.id, sent);
  await fetch(
    `${process.env.E2E_API_URL ?? 'http://localhost:3000'}/api/v1/public/unsubscribe/${usedToken}`,
    {
      method: 'POST',
    },
  );
  const ctx: Ctx = {
    f,
    sent,
    scheduled,
    paused,
    offBase: off.business.base,
    token: unsubscribeToken(f.host.business.id, f.meera.id, sent),
    usedToken,
  };
  const emails: Record<Who, string | null> = {
    manager: f.manager.email,
    staff: staff.email,
    offOwner: off.email,
    public: null,
  };
  for (const who of ['manager', 'staff', 'offOwner', 'public'] as const) {
    const batch = shots.filter(
      (s) => s.as === who && (!only || only.some((o) => s.name.startsWith(o))),
    );
    if (batch.length) await shoot(browser, batch, ctx, emails[who]);
  }
});
