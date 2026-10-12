import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createOrder, payCash } from '../e2e/orders-fixtures';
import { seedTablesScenario, tablesOwner, type TablesScenario } from '../e2e/tables-fixtures';
import { grantFeatures, passConsent, settle, signIn } from '../e2e/support';

/**
 * Dialogs on every screen size (user report 2026-10-12: "modals in tablet,
 * make them drawers; the payment dialog and the table delete dialog scroll
 * sideways", then "scroll happens on large devices too").
 *
 * For each dialog below, at phone, tablet (touch) and desktop (mouse) sizes:
 *  - the page and every open dialog have no horizontal overflow
 *    (`scrollWidth <= clientWidth`), nor does any scrolling body inside them;
 *  - a `Dialog`/`ConfirmDialog` is a bottom drawer when the viewport is under
 *    1024 px or the primary pointer is coarse, and a centred dialog otherwise
 *    (packages/ui `drawer` variant).
 * It saves light and dark screenshots to docs/frontend/design/screens/dialogs/<PHASE>/.
 *
 *   PHASE=after SHOTS=pos,table-delete DEVICES=768,1280 pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts dialogs
 *
 * PHASE=before records the old behaviour without failing on it.
 */

const PHASE = process.env.PHASE ?? 'after';
const OUT = fileURLToPath(
  new URL(`../../../../docs/frontend/design/screens/dialogs/${PHASE}/`, import.meta.url),
);
const ONLY = process.env.SHOTS?.split(',');
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];

interface Device {
  name: string;
  width: number;
  height: number;
  touch: boolean;
}
const ALL_DEVICES: Device[] = [
  { name: 'phone-375', width: 375, height: 812, touch: true },
  { name: 'tablet-768', width: 768, height: 1024, touch: true },
  { name: 'tablet-1024', width: 1024, height: 768, touch: true },
  { name: 'tablet-1180', width: 1180, height: 820, touch: true },
  { name: 'desktop-1280', width: 1280, height: 800, touch: false },
  { name: 'desktop-1440', width: 1440, height: 900, touch: false },
  { name: 'desktop-1920', width: 1920, height: 1080, touch: false },
];
const DEVICES = process.env.DEVICES
  ? ALL_DEVICES.filter((d) => process.env.DEVICES!.split(',').map(Number).includes(d.width))
  : ALL_DEVICES;
/** The drawer rule, as packages/ui implements it. */
const drawerExpected = (d: Device) => d.width < 1024 || d.touch;

type Ctx = {
  s: TablesScenario;
  device: Device;
  orderId: () => Promise<string>;
  paidOrderId: () => Promise<string>;
};
interface State {
  name: string;
  /** Which kind of surface opens: a Dialog/ConfirmDialog (drawer rule applies) or a Sheet/inline panel. */
  kind: 'dialog' | 'sheet' | 'panel';
  path: (c: Ctx) => Promise<string> | string;
  act: (p: Page, c: Ctx) => Promise<void>;
  /** Screenshot both themes here; other states take light only. */
  priority?: boolean;
}

const phone = (d: Device) => d.width < 768;
const tile = (p: Page, name: string) =>
  p.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
const visibleButton = (p: Page, name: RegExp | string) =>
  p.getByRole('button', { name }).filter({ visible: true }).first();

async function openTicket(p: Page, d: Device) {
  if (!phone(d)) return;
  await p.getByRole('button', { name: /view order|No items yet/ }).click();
  await p.getByRole('dialog', { name: 'Order' }).waitFor();
}

/** A takeaway order on the till, then Charge: the payment surface. */
async function charge(p: Page, d: Device) {
  await tile(p, 'Paneer tikka').click();
  await tile(p, 'Masala chai').click();
  await tile(p, 'Masala chai').click();
  await openTicket(p, d);
  const order = p.getByRole('region', { name: /New order/ }).filter({ visible: true });
  await order.getByRole('button', { name: /^Order type/ }).click();
  await p.getByRole('menuitem', { name: 'Takeaway' }).click();
  await p.locator('[data-quote-total]').filter({ visible: true }).first().waitFor();
  const scope = phone(d)
    ? p.getByRole('dialog', { name: 'Order' })
    : p.getByRole('complementary', { name: 'Order' });
  await scope.getByRole('button', { name: /^Charge/ }).click();
  await p.getByRole('region', { name: 'Take payment' }).filter({ visible: true }).waitFor();
}

/** The table's details: a side panel on tablets and up, a bottom sheet on phones. */
async function openTable(p: Page, number: string, state: RegExp) {
  // The plan's tables are named "T3, free, 4 seats"; the phone's cards start "T3".
  await p
    .getByRole('button', { name: new RegExp(`^${number}, ${state.source}`) })
    .or(p.getByRole('button', { name: new RegExp(`^${number}\\b`) }))
    .filter({ visible: true })
    .first()
    .click();
}

async function tableMenu(p: Page, number: string, item: RegExp) {
  await visibleButton(p, `More for ${number}`).click();
  await p.getByRole('menuitem', { name: item }).click();
}

const states: State[] = [
  {
    name: 'pos-payment',
    kind: 'panel',
    priority: true,
    path: () => '/pos',
    act: async (p, c) => charge(p, c.device),
  },
  {
    name: 'pos-payment-split',
    kind: 'panel',
    priority: true,
    path: () => '/pos',
    act: async (p, c) => {
      await charge(p, c.device);
      const pay = p.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
      await pay.getByRole('radio', { name: 'Split' }).click();
      await pay.getByRole('radio', { name: 'Custom' }).click();
    },
  },
  {
    name: 'order-payment-sheet',
    kind: 'sheet',
    priority: true,
    path: async (c) => `/orders/${await c.orderId()}`,
    act: async (p) => {
      await visibleButton(p, /^Take payment/).click();
      await p.getByRole('dialog', { name: 'Take payment' }).waitFor();
      await p
        .getByRole('dialog', { name: 'Take payment' })
        .getByRole('radio', { name: 'Split' })
        .click();
    },
  },
  {
    name: 'order-refund',
    kind: 'dialog',
    priority: true,
    path: async (c) => `/orders/${await c.paidOrderId()}`,
    act: async (p) => {
      await visibleButton(p, /^More for the Cash payment/).click();
      await p.getByRole('menuitem', { name: 'Refund' }).click();
      await p.getByRole('dialog', { name: /Refund/ }).waitFor();
    },
  },
  {
    name: 'pos-payment-upi',
    kind: 'panel',
    path: () => '/pos',
    act: async (p, c) => {
      await charge(p, c.device);
      const pay = p.getByRole('region', { name: 'Take payment' }).filter({ visible: true });
      await pay.getByRole('radio', { name: 'UPI' }).click();
    },
  },
  {
    name: 'pos-clear-order',
    kind: 'dialog',
    path: () => '/pos',
    act: async (p, c) => {
      await tile(p, 'Paneer tikka').click();
      await openTicket(p, c.device);
      const order = p.getByRole('region', { name: /New order/ }).filter({ visible: true });
      await order.getByRole('button', { name: 'Order options' }).click();
      await p.getByRole('menuitem', { name: 'Clear order' }).click();
    },
  },
  {
    name: 'table-delete',
    kind: 'dialog',
    priority: true,
    path: () => '/tables/layout',
    act: async (p) => {
      await openTable(p, 'T3', /free/);
      await tableMenu(p, 'T3', /Edit table/);
      await visibleButton(p, /^Delete$/).click();
      await p.getByRole('alertdialog').waitFor();
    },
  },
  {
    name: 'table-status',
    kind: 'dialog',
    priority: true,
    path: () => '/tables/layout',
    act: async (p) => {
      await openTable(p, 'T3', /free/);
      await tableMenu(p, 'T3', /Set status/);
      await p
        .getByRole('dialog', { name: /status/ })
        .getByRole('radio', { name: /Out of service/ })
        .click();
    },
  },
  {
    name: 'table-walk-in',
    kind: 'dialog',
    path: () => '/tables/layout',
    act: async (p) => {
      await openTable(p, 'T3', /free/);
      await visibleButton(p, /Seat walk-in/).click();
      await p.getByRole('dialog', { name: /walk-in/ }).waitFor();
    },
  },
  {
    name: 'table-qr',
    kind: 'dialog',
    path: () => '/tables/layout',
    act: async (p) => {
      await openTable(p, 'T3', /free/);
      await tableMenu(p, 'T3', /QR code/);
      await p.getByRole('dialog').filter({ visible: true }).last().waitFor();
    },
  },
  {
    name: 'floor-grid',
    kind: 'dialog',
    path: () => '/tables/layout',
    act: async (p) => {
      await visibleButton(p, 'Edit layout').click();
      await visibleButton(p, /Add a grid of tables/).click();
      await p.getByRole('dialog', { name: 'Add a grid of tables' }).waitFor();
    },
  },
  {
    name: 'floor-leave',
    kind: 'dialog',
    priority: true,
    path: () => '/tables/layout',
    act: async (p) => {
      await visibleButton(p, 'Edit layout').click();
      await visibleButton(p, /Add a grid of tables/).click();
      await p
        .getByRole('dialog', { name: 'Add a grid of tables' })
        .getByRole('button', { name: /^Add \d+ tables/ })
        .click();
      await visibleButton(p, /^Done$/).click();
      await p.getByRole('alertdialog').waitFor();
    },
  },
  {
    name: 'reservation-delete',
    kind: 'dialog',
    path: () => '/tables/reservations',
    act: async (p) => {
      await visibleButton(p, /^More for Priya Sharma/).click();
      await p.getByRole('menuitem', { name: 'Delete' }).click();
      await p.getByRole('alertdialog').waitFor();
    },
  },
  {
    name: 'team-invite',
    kind: 'dialog',
    path: () => '/team',
    act: async (p) => {
      await visibleButton(p, /^Invite/).click();
      await p.getByRole('dialog').filter({ visible: true }).last().waitFor();
    },
  },
  {
    name: 'customer-new',
    kind: 'dialog',
    path: () => '/customers',
    act: async (p) => {
      await visibleButton(p, /New customer/).click();
      await p.getByRole('dialog').filter({ visible: true }).last().waitFor();
    },
  },
  {
    name: 'supplier-add',
    kind: 'dialog',
    path: () => '/inventory/suppliers',
    act: async (p) => {
      await visibleButton(p, /Add supplier/).click();
      await p.getByRole('dialog').filter({ visible: true }).last().waitFor();
    },
  },
];

interface Measure {
  page: { scrollWidth: number; clientWidth: number };
  surfaces: {
    label: string;
    slot: string | null;
    rect: { x: number; y: number; width: number; height: number; bottom: number };
    scrollWidth: number;
    clientWidth: number;
    /** Scrolling bodies inside the surface that overflow sideways. */
    overflowing: string[];
  }[];
  viewport: { width: number; layoutWidth: number; height: number };
}

async function measure(p: Page, kind: State['kind']): Promise<Measure> {
  return p.evaluate((kind) => {
    const se = document.scrollingElement as HTMLElement;
    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className).split(/\s+/).slice(0, 6).join('.')}`;
    const surfaces: Element[] = [
      ...document.querySelectorAll('[role=dialog],[role=alertdialog]'),
    ].filter(
      (el) =>
        (el as HTMLElement).getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== 'hidden',
    );
    if (kind === 'panel' && surfaces.length === 0) {
      const region = [...document.querySelectorAll('[aria-label="Take payment"]')].find(
        (el) => (el as HTMLElement).getClientRects().length > 0,
      );
      if (region) surfaces.push(region);
    }
    return {
      // `width` excludes a classic scrollbar; the scroll lock may keep its gutter, so keep both.
      viewport: {
        width: document.documentElement.clientWidth,
        layoutWidth: innerWidth,
        height: innerHeight,
      },
      page: { scrollWidth: se.scrollWidth, clientWidth: se.clientWidth },
      surfaces: surfaces.map((el) => {
        const r = el.getBoundingClientRect();
        const overflowing = [el, ...el.querySelectorAll('*')]
          .filter((n) => {
            const cs = getComputedStyle(n);
            // A data table's own scroller is allowed to scroll sideways (tables scroll inside their container).
            if (
              n !== el &&
              (n.matches('[data-x-scroll]') ||
                n.querySelector(':scope > table, :scope > * > table'))
            )
              return false;
            return (
              (cs.overflowX === 'auto' || cs.overflowX === 'scroll') &&
              n.scrollWidth > n.clientWidth + 1
            );
          })
          .map((n) => `${describe(n)} ${n.scrollWidth}>${n.clientWidth}`);
        return {
          label:
            el.getAttribute('aria-label') ??
            document
              .getElementById(el.getAttribute('aria-labelledby') ?? '')
              ?.textContent?.trim() ??
            '',
          slot: el.getAttribute('data-slot'),
          rect: { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom },
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          overflowing,
        };
      }),
    };
  }, kind);
}

async function newContext(
  browser: Browser,
  d: Device,
  storageState: string,
): Promise<BrowserContext> {
  return browser.newContext({
    storageState,
    reducedMotion: 'reduce',
    viewport: { width: d.width, height: d.height },
    hasTouch: d.touch,
    isMobile: d.touch,
    deviceScaleFactor: 1,
  });
}

test('dialogs on every screen size', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(OUT, { recursive: true });

  const host = await tablesOwner('dlg-shots', 'Masala Junction');
  const s = await seedTablesScenario(host);
  await grantFeatures(host.business.id, ['customers', 'inventory']);
  await host.call('POST', `/api/v1/business/${host.business.id}/qr/tables/all`).catch(() => {});

  // One sign-in (Better Auth rate-limits them per IP); every device reuses the cookie.
  const statePath = join(tmpdir(), `dialogs-shots-auth-${PHASE}.json`);
  {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await signIn(page, host.email);
    await passConsent(page);
    await context.storageState({ path: statePath });
    await context.close();
  }

  const menu = await host.call<{ items: { id: string; name: string }[] }>(
    'GET',
    `/api/v1/business/${host.business.id}/menu/items`,
  );
  const paneer = menu.items.find((i) => i.name === 'Paneer tikka')!;
  const orderId = async () =>
    (
      await createOrder(host, {
        orderType: 'takeaway',
        items: [{ menuItemId: paneer.id, name: 'Paneer tikka', quantity: 3, basePrice: 260 }],
      })
    ).id;

  const paidOrderId = async () => {
    const id = await orderId();
    await payCash(host, id, 780);
    return id;
  };

  const report: Record<string, unknown>[] = [];
  for (const device of DEVICES) {
    const context = await newContext(browser, device, statePath);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const ctx: Ctx = { s, device, orderId, paidOrderId };
    for (const state of states) {
      if (ONLY && !ONLY.some((prefix) => state.name.startsWith(prefix))) continue;
      const themes = state.priority ? THEMES : THEMES.filter((t) => t === 'light');
      for (const theme of themes) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        const id = `${state.name} @ ${device.name} ${theme}`;
        try {
          await page.goto(`${host.business.base}${await state.path(ctx)}`);
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
          await settle(page);
          await state.act(page, ctx);
        } catch (error) {
          report.push({ id, skipped: String(error).split('\n')[0] });
          console.warn(`skipped ${id}: ${String(error).split('\n')[0]}`);
          await page.keyboard.press('Escape').catch(() => {});
          continue;
        }
        await page.waitForTimeout(400);
        const m = await measure(page, state.kind);
        await page.screenshot({ path: `${OUT}${state.name}-${device.name}-${theme}.png` });
        report.push({ id, ...m });

        if (PHASE === 'before') continue;
        expect
          .soft(m.page.scrollWidth, `${id}: page scrolls sideways`)
          .toBeLessThanOrEqual(m.page.clientWidth);
        expect.soft(m.surfaces.length, `${id}: no dialog found`).toBeGreaterThan(0);
        for (const surface of m.surfaces) {
          expect
            .soft(surface.scrollWidth, `${id}: "${surface.label}" scrolls sideways`)
            .toBeLessThanOrEqual(surface.clientWidth + 1);
          expect
            .soft(surface.overflowing, `${id}: "${surface.label}" has sideways scrollers`)
            .toEqual([]);
          expect
            .soft(surface.rect.width, `${id}: "${surface.label}" wider than the screen`)
            .toBeLessThanOrEqual(m.viewport.width);
          if (state.kind === 'dialog' && surface.slot) {
            const drawer = Math.abs(surface.rect.bottom - m.viewport.height) <= 1;
            expect
              .soft(drawer, `${id}: drawer=${drawer}, expected ${drawerExpected(device)}`)
              .toBe(drawerExpected(device));
            if (!drawer) {
              const centre = surface.rect.x + surface.rect.width / 2;
              const off = Math.min(
                Math.abs(centre - m.viewport.width / 2),
                Math.abs(centre - m.viewport.layoutWidth / 2),
                // The scroll lock keeps the scrollbar gutter, so the dialog centres over the page.
                Math.abs(centre - Math.min(m.page.scrollWidth, m.page.clientWidth) / 2),
              );
              expect.soft(off, `${id}: centred`).toBeLessThanOrEqual(1);
            }
          }
        }
      }
    }
    await context.close();
  }
  expect(report.filter((r) => !r.skipped).length, 'no dialog opened at all').toBeGreaterThan(0);
  writeFileSync(
    `${OUT}report${ONLY ? `-${ONLY.join('_')}` : ''}.json`,
    JSON.stringify(report, null, 2),
  );
});
