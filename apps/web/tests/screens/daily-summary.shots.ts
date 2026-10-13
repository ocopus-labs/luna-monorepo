import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { test, type Browser, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { istInstant } from '../e2e/analytics-fixtures';
import { seedClosedSession, seedFinanceMenu, sale } from '../e2e/finance-fixtures';
import { orderStatus, restaurantOwner, upgradeToPro } from '../e2e/orders-fixtures';
import { grantFeatures, passConsent, settle, signIn } from '../e2e/support';
import { setUserName, teamMember } from '../e2e/team-fixtures';
import { retimeOrder } from '../e2e/analytics-fixtures';

/**
 * Design-review screenshots of the owner's daily summary
 * (restroiq-gaps-brief §1.8, WA-08; docs/frontend/design/screens/
 * daily-summary): Settings › Notifications (empty, recipients, the add
 * sheet, the code step, preview, test sent, plan-locked on Free) and
 * Account › Notifications, at 375 and 768 (touch: dialogs are drawers) and
 * 1440 (mouse), light and dark. Plus a rendered sample of the WhatsApp text
 * and the email. Every user is a `qa.e2e+ds-…@example.test` one, on the
 * pos_test database; the API runs `WHATSAPP_PROVIDER=fake`, whose log
 * (`E2E_API_LOG`) carries the verification codes.
 *
 *   E2E_BASE_URL=http://localhost:5194 E2E_API_URL=http://localhost:3022 \
 *   E2E_API_LOG=…/api.log E2E_DATABASE_URL=<pos_test> \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts daily-summary
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/daily-summary/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1440]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1440: 900 };
const touch = (w: number) => w < 1440;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The plan straight in the database, before the API caches the tier. */
async function onPlan(businessId: string, slug: 'free' | 'growth'): Promise<void> {
  await db((c) =>
    c.query(
      `update subscriptions set plan_id = (select id from subscription_plans where slug = $2),
         source = 'admin', status = 'active', comp_until = now() + interval '30 days'
       where restaurant_id = $1 and status in ('trialing', 'active', 'past_due', 'on_hold')`,
      [businessId, slug],
    ),
  );
}

/** The newest code the fake provider "sent" to a number ending in `last4`. */
function codeFor(last4: string): string {
  // Strip ANSI colours (ESC [ … m) without a control character in a regex.
  const log = readFileSync(process.env.E2E_API_LOG!, 'utf8')
    .split(String.fromCharCode(27))
    .map((part, i) => (i === 0 ? part : part.replace(/^\[[0-9;]*m/, '')))
    .join('');
  const re = new RegExp(`recipient_verify_v1 → •••• ${last4} \\["(\\d{6})"\\]`, 'g');
  const all = [...log.matchAll(re)];
  if (all.length === 0) throw new Error(`no code for •••• ${last4} in the API log`);
  return all[all.length - 1]![1]!;
}

const OWNER_PHONE = '+91 98450 13210';
const ACCOUNTANT_PHONE = '+91 99000 45127';

test('daily summary screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(OUT, { recursive: true });
  if (!process.env.SHOTS) {
    for (const f of readdirSync(OUT)) if (f.endsWith('.png')) rmSync(`${OUT}${f}`);
  }

  // ── Apla Adda on Pro: a real yesterday to summarise ──────────────────
  const main = await restaurantOwner('ds-owner', 'Apla Adda');
  await upgradeToPro(main);
  await grantFeatures(main.business.id, ['inventory', 'team', 'menu']);
  await setUserName(main.email, 'Asha Kulkarni');
  const biz = `/api/v1/business/${main.business.id}`;
  const tag = main.business.slug.slice(0, 10);
  const manager = await teamMember(main, `ds-mgr-${tag}`, 'manager', 'Ravi Menon');
  const accountant = await teamMember(main, `ds-acc-${tag}`, 'accountant', 'Meera Iyer');
  await teamMember(main, `ds-stf-${tag}`, 'staff', 'Sunil Pawar');

  const menu = await seedFinanceMenu(main);
  const items = [
    { id: menu.paneer, name: 'Paneer tikka', price: 260 },
    { id: menu.chai, name: 'Masala chai', price: 40 },
    { id: menu.thali, name: 'Veg thali', price: 280 },
    { id: menu.lassi, name: 'Sweet lassi', price: 90 },
  ];
  const methods = ['upi', 'cash', 'upi', 'card', 'upi', 'cash'] as const;
  const hours = [9, 10, 12, 12, 13, 13, 13, 14, 16, 18, 19, 19, 20, 20, 20, 21, 21, 22];
  let n = 0;
  async function day(offset: number, count: number) {
    for (let k = 0; k < count; k++) {
      const pick = items[(n * 7 + 3) % items.length]!;
      const h = hours[k % hours.length]!;
      const s = await sale(main, pick.id, pick.name, pick.price, methods[n % methods.length]!, {
        quantity: 1 + (n % 3),
      });
      await orderStatus(main, s.orderId, 'completed').catch(() => {});
      await retimeOrder(
        s.orderId,
        istInstant(
          offset,
          `${String(h).padStart(2, '0')}:${String((k * 13) % 60).padStart(2, '0')}`,
        ),
      );
      n++;
    }
  }
  await day(-1, 26);
  await day(-8, 22);
  // A cancelled order yesterday.
  const cancelled = await main.call<{ order: { id: string } }>('POST', `${biz}/orders`, {
    orderType: 'takeaway',
    items: [{ menuItemId: menu.chai, name: 'Masala chai', quantity: 2, basePrice: 40 }],
    idempotencyKey: `ds-cancel-${Date.now()}`,
  });
  await orderStatus(main, cancelled.order.id, 'cancelled').catch(() => {});
  await retimeOrder(cancelled.order.id, istInstant(-1, '15:20'));
  // Two Swiggy/Zomato orders yesterday (PR #162): their own "Via apps" line.
  await main.call('PUT', `${biz}/settings/aggregators`, {
    channels: [
      { channel: 'swiggy', enabled: true },
      { channel: 'zomato', enabled: true },
    ],
  });
  for (const [channel, ext] of [
    ['swiggy', '4521'],
    ['zomato', '7781302'],
  ] as const) {
    const r = await main.call<{ order: { id: string } }>('POST', `${biz}/orders`, {
      orderType: 'delivery',
      orderSource: 'aggregator',
      channel,
      externalOrderId: ext,
      items: [{ menuItemId: menu.thali, name: 'Veg thali', quantity: 2, basePrice: 280 }],
      idempotencyKey: `ds-app-${channel}-${Date.now()}`,
    });
    await retimeOrder(r.order.id, istInstant(-1, '20:10'));
  }
  // The drawer Ravi closed last night, ₹220 short.
  await seedClosedSession(main, {
    openedBy: manager.userId,
    closedBy: manager.userId,
    openedAt: istInstant(-1, '09:00'),
    closedAt: istInstant(-1, '23:42'),
    opening: 2000,
    expected: 9840,
    actual: 9620,
  });
  // Stock below par now.
  for (const body of [
    {
      name: 'Paneer',
      category: 'dairy',
      displayUnit: 'kg',
      unitCost: 380,
      parLevel: 3,
      openingStock: { qty: 0.4, unit: 'kg' },
    },
    {
      name: 'Milk',
      category: 'dairy',
      displayUnit: 'l',
      unitCost: 64,
      parLevel: 10,
      openingStock: { qty: 2, unit: 'l' },
    },
    {
      name: 'Takeaway cups',
      category: 'packaging',
      displayUnit: 'piece',
      unitCost: 3,
      parLevel: 200,
      openingStock: { qty: 40, unit: 'piece' },
    },
    {
      name: 'Coriander',
      category: 'vegetables',
      displayUnit: 'kg',
      unitCost: 80,
      parLevel: 1,
      openingStock: { qty: 0.2, unit: 'kg' },
    },
  ]) {
    await main
      .call('POST', `${biz}/inventory`, body)
      .catch((e) => console.warn('stock', String(e)));
  }

  // ── A Free business: email only ──────────────────────────────────────
  const free = await restaurantOwner('ds-free', 'Chai Point Kothrud');
  await setUserName(free.email, 'Nikhil Joshi');
  await onPlan(free.business.id, 'free');

  const sessions = new Map<string, Page>();
  async function as(b: Browser, who: Owner, isTouch: boolean): Promise<Page> {
    const key = `${who.email}:${isTouch}`;
    let page = sessions.get(key);
    if (!page) {
      const context = await b.newContext({
        reducedMotion: 'reduce',
        hasTouch: isTouch,
        // The preview's service worker precache can lag a rebuild; it isn't under review.
        serviceWorkers: 'block',
      });
      page = await context.newPage();
      page.setDefaultTimeout(30_000);
      for (let attempt = 0; ; attempt++) {
        try {
          await signIn(page, who.email);
          break;
        } catch (error) {
          if (attempt >= 4) throw error;
          await page.waitForTimeout(20_000);
        }
      }
      await passConsent(page);
      sessions.set(key, page);
    }
    return page;
  }

  const settingsPath = (o: Owner) => `${o.business.base}/settings/notifications`;
  const dialog = (p: Page) => p.getByRole('dialog').filter({ visible: true }).first();

  interface State {
    name: string;
    who: Owner;
    path: string;
    act?: (p: Page) => Promise<void>;
    fullPage?: boolean;
  }

  async function shoot(states: State[]) {
    const only = process.env.SHOTS?.split(',').filter(Boolean);
    for (const state of states) {
      if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
      for (const width of WIDTHS) {
        const page = await as(browser, state.who, touch(width));
        for (const theme of THEMES) {
          await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
          await page.emulateMedia({ colorScheme: theme });
          for (let attempt = 0; ; attempt++) {
            try {
              await page.goto(state.path);
              await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
              await settle(page);
              await state.act?.(page);
              break;
            } catch (error) {
              if (attempt >= 1) {
                throw new Error(`${state.name} @ ${width} ${theme}: ${String(error)}`, {
                  cause: error,
                });
              }
              await page.keyboard.press('Escape').catch(() => {});
              await page.waitForTimeout(3000);
            }
          }
          await page.waitForTimeout(500);
          await page.screenshot({
            path: `${OUT}${state.name}-${width}-${theme}.png`,
            fullPage: state.fullPage ?? false,
          });
          await page.keyboard.press('Escape').catch(() => {});
        }
      }
    }
  }

  // 01: nobody yet, summary off.
  await shoot([{ name: '01-empty', who: main, path: settingsPath(main), fullPage: true }]);

  // Recipients: the owner on WhatsApp (verified from their own session),
  // Ravi by email, Meera asked to add her own number (invited).
  const ownerId = (
    await main.call<{ members: { userId: string; isSelf: boolean }[] }>(
      'GET',
      `${biz}/notifications/recipients/members`,
    )
  ).members.find((m) => m.isSelf)!.userId;
  const mine = await main.call<{ recipient: { id: string } }>(
    'POST',
    `${biz}/notifications/recipients`,
    {
      userId: ownerId,
      channel: 'whatsapp',
      address: OWNER_PHONE,
    },
  );
  await main.call('POST', `${biz}/notifications/recipients/${mine.recipient.id}/verify`, {
    code: codeFor('3210'),
  });
  await main.call('POST', `${biz}/notifications/recipients`, {
    userId: manager.userId,
    channel: 'email',
  });
  await main.call('POST', `${biz}/notifications/recipients`, {
    userId: accountant.userId,
    channel: 'whatsapp',
  });
  // Meera, signed in as herself (Account › Notifications).
  const meera: Owner = {
    email: accountant.email,
    name: accountant.name,
    call: accountant.call,
    business: main.business,
  };
  await main.call('PUT', `${biz}/notifications/daily-summary`, {
    enabled: true,
    sendAt: '09:00',
    sections: ['sales', 'orders', 'top_items', 'payments', 'cash', 'low_stock'],
  });

  // The rendered samples (the WhatsApp text and the email), from the server.
  const preview = await main.call<{
    whatsappText: string;
    emailSubject: string;
    emailText: string;
    emailHtml: string;
  }>('GET', `${biz}/notifications/daily-summary/preview`);
  writeFileSync(`${OUT}sample-whatsapp.txt`, `${preview.whatsappText}\n\n[ Open dashboard ]\n`);
  writeFileSync(`${OUT}sample-email.html`, preview.emailHtml);
  writeFileSync(
    `${OUT}sample-email.txt`,
    `Subject: ${preview.emailSubject}\n\n${preview.emailText}\n`,
  );
  {
    const page = await (await browser.newContext()).newPage();
    await page.setViewportSize({ width: 680, height: 900 });
    await page.setContent(preview.emailHtml, { waitUntil: 'load' });
    await page.screenshot({ path: `${OUT}sample-email-680.png`, fullPage: true });
    await page.close();
  }

  await shoot([
    { name: '02-recipients', who: main, path: settingsPath(main), fullPage: true },
    {
      name: '03-add-recipient',
      who: main,
      path: settingsPath(main),
      act: async (p) => {
        await p
          .getByRole('button', { name: 'Add recipient' })
          .filter({ visible: true })
          .first()
          .click();
        const d = dialog(p);
        await d.getByRole('button', { name: 'Show options' }).click();
        await p.getByRole('option', { name: /Ravi Menon/ }).click();
        // Someone else's WhatsApp: no number field, an ask instead.
        await d.locator('[data-invite-notice]').waitFor();
        await d.getByRole('button', { name: 'Ask Ravi' }).waitFor();
      },
    },
    // Meera's own account: invited, then adding her number and the code step.
    { name: '04a-member-invited', who: meera, path: '/dashboard/notifications', fullPage: true },
    {
      name: '04b-member-number',
      who: meera,
      path: '/dashboard/notifications',
      act: async (p) => {
        const add = p.getByRole('button', { name: 'Add number' });
        if (!(await add.isVisible())) return;
        await add.click();
        await dialog(p).getByLabel('WhatsApp number').fill(ACCOUNTANT_PHONE);
      },
    },
    {
      name: '04c-member-code-step',
      who: meera,
      path: '/dashboard/notifications',
      act: async (p) => {
        const add = p.getByRole('button', { name: 'Add number' });
        if (await add.isVisible()) {
          await add.click();
          const d = dialog(p);
          await d.getByLabel('WhatsApp number').fill(ACCOUNTANT_PHONE);
          await d.getByRole('button', { name: 'Send code' }).click();
        } else {
          await p.getByRole('button', { name: 'Enter code' }).click();
        }
        const d = dialog(p);
        await d.getByText('Enter the code').waitFor();
        await d.getByRole('textbox').first().pressSequentially('48', { delay: 40 });
      },
    },
    {
      name: '05-preview-whatsapp',
      who: main,
      path: settingsPath(main),
      act: async (p) => {
        await p.getByRole('button', { name: 'Preview' }).click();
        await p.locator('[data-message-preview]').waitFor();
      },
    },
    {
      name: '06-preview-email',
      who: main,
      path: settingsPath(main),
      act: async (p) => {
        await p.getByRole('button', { name: 'Preview' }).click();
        await p.locator('[data-message-preview]').waitFor();
        await dialog(p).getByRole('radio', { name: 'Email' }).click();
        await p.locator('iframe[title="Email preview"]').waitFor();
        await p.waitForTimeout(400);
      },
    },
  ]);

  // 07: Send me a test (3 a day: only the first widths/themes get real sends).
  let tests = 0;
  await shoot([
    {
      name: '07-test-sent',
      who: main,
      path: settingsPath(main),
      act: async (p) => {
        if (tests >= 3) {
          // Out of tests for today: reset the counter in the test database.
          await db((c) =>
            c.query(
              `delete from daily_summary_deliveries where restaurant_id = $1 and kind = 'test'`,
              [main.business.id],
            ),
          );
          tests = 0;
        }
        await p.getByRole('button', { name: 'Send me a test' }).click();
        tests++;
        await p.getByText(/Test sent on WhatsApp/).waitFor();
      },
    },
  ]);

  // 08: Free plan, with the owner by email.
  const freeOwnerId = (
    await free.call<{ members: { userId: string; isSelf: boolean }[] }>(
      'GET',
      `/api/v1/business/${free.business.id}/notifications/recipients/members`,
    )
  ).members.find((m) => m.isSelf)!.userId;
  await free.call('POST', `/api/v1/business/${free.business.id}/notifications/recipients`, {
    userId: freeOwnerId,
    channel: 'email',
  });
  await shoot([
    { name: '08-plan-locked-free', who: free, path: settingsPath(free), fullPage: true },
  ]);

  // 09: Account › Notifications for the owner (WhatsApp, active).
  await shoot([
    {
      name: '09-account-notifications',
      who: main,
      path: '/dashboard/notifications',
      fullPage: true,
    },
  ]);

  // 10: Ravi demoted to staff: his row says nothing is sent (the server skips him).
  await main.call('PATCH', `${biz}/team/${manager.id}/role`, { role: 'staff' });
  await shoot([
    { name: '10-demoted-skipped', who: main, path: settingsPath(main), fullPage: true },
  ]);
});
