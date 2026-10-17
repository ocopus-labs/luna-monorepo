import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { owner, setFeature, type Owner } from '../e2e/catalog-fixtures';
import { PASSWORD, expectNoA11yViolations, settle } from '../e2e/support';

/**
 * TAURI-05 / NAT-05 in a browser, on the SPA build (the artefact the Android
 * app embeds): Account › This device › Printers at 360/412/1280, light and
 * dark, each checked with axe, plus the Add a printer dialog.
 *
 * A desktop browser has no printer plugin, so the page gets a fake transport
 * (`window.__ocopusPrintPreview`, honoured only under automation): a network
 * printer, a paired Bluetooth printer and a USB printer that answer like
 * healthy ones. Real printing (LAN to a TCP 9100 mock) is checked on the
 * emulator; Bluetooth, USB and Sunmi need hardware.
 *
 *   PUBLIC_API_BASE=http://localhost:3091 pnpm --filter web build:spa
 *   (API: FRONTEND_URL=http://localhost:5193, NATIVE_APP_ORIGINS=http://localhost:5192)
 *   E2E_SPA_URL=http://localhost:5192 E2E_BASE_URL=http://localhost:5193 E2E_API_URL=http://localhost:3091 E2E_DATABASE_URL=<pos_test> \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts nat05-printers.shots.ts
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/nat-05/', import.meta.url),
);
const WIDTHS = [360, 412, 1280] as const;
/** The SPA build; E2E_BASE_URL stays the web origin the API trusts for the fixtures. */
const SPA = (process.env.E2E_SPA_URL ?? 'http://localhost:5192').replace(/\/$/, '');
const THEMES = ['light', 'dark'] as const;

let host: Owner;
const stations: { id: string; name: string }[] = [];

/** Runs in the page before the app: the fake transport and this device's printers. */
function preview(seed: { stations: { id: string; name: string }[] }) {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  (window as unknown as Record<string, unknown>).__ocopusPrintPreview = {
    kind: 'capacitor',
    availability: async () => ({
      lan: true,
      bluetooth: true,
      bluetoothPermission: true,
      usb: true,
      sunmi: false,
      imin: false,
    }),
    discover: async (t: string) => {
      await wait(120);
      if (t === 'bluetooth') {
        return [
          {
            target: { transport: 'bluetooth', address: '66:22:B3:01:02:03' },
            name: 'MPT-II',
            detail: '66:22:B3:01:02:03',
            needsPermission: false,
          },
          {
            target: { transport: 'bluetooth', address: 'DC:0D:30:9A:11:42' },
            name: 'BlueTooth Printer',
            detail: 'DC:0D:30:9A:11:42',
            needsPermission: false,
          },
        ];
      }
      if (t === 'usb') {
        return [
          {
            target: { transport: 'usb', vendorId: 0x0416, productId: 0x5011 },
            name: 'Xprinter XP-58',
            detail: '0416:5011',
            needsPermission: true,
          },
        ];
      }
      return [];
    },
    requestAccess: async () => true,
    write: async (_t: unknown, bytes: Uint8Array) => ({ bytes: bytes.length, ms: 38 }),
    status: async (t: { transport: string }) =>
      t.transport === 'bluetooth'
        ? { online: true, paperOut: true, coverOpen: false, message: 'The printer is out of paper.' }
        : { online: true, paperOut: false, coverOpen: false, message: null },
  };
  const [grill, bar] = seed.stations;
  const config = {
    printers: [
      {
        id: 'p-kitchen',
        name: 'Kitchen',
        target: { transport: 'lan', host: '192.168.1.50', port: 9100 },
        paperWidth: 80,
        mode: 'text',
      },
      {
        id: 'p-counter',
        name: 'Counter',
        target: { transport: 'bluetooth', address: '66:22:B3:01:02:03' },
        paperWidth: 58,
        mode: 'text',
      },
    ],
    receiptPrinterId: 'p-counter',
    kotPrinterId: 'p-kitchen',
    stationPrinters: grill && bar ? { [grill.id]: 'p-kitchen', [bar.id]: 'p-counter' } : {},
    cashDrawer: true,
  };
  if (!localStorage.getItem('device:device-printers')) {
    localStorage.setItem('device:device-printers', JSON.stringify({ v: config, at: Date.now() }));
  }
}

async function signedInPage(
  browser: Browser,
  view: { width: number; height?: number; theme: 'light' | 'dark' },
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height ?? 900 },
    deviceScaleFactor: 2,
    isMobile: view.width < 600,
    hasTouch: view.width < 600,
    colorScheme: view.theme,
    reducedMotion: 'reduce',
  });
  await context.addInitScript(preview, { stations });
  const page = await context.newPage();
  await page.goto(`${SPA}/login`);
  await page.getByLabel('Email').fill(host.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  if (new URL(page.url()).pathname === '/consent') {
    await page.getByRole('button', { name: 'I’ve read this, continue' }).click();
  }
  return page;
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  host = await owner(`nat05-${Date.now()}`, 'Tandoor House');
  await setFeature(host, 'kds', true);
  const biz = `/api/v1/business/${host.business.id}`;
  for (const name of ['Grill', 'Bar', 'Tandoor']) {
    const s = await host.call<{ station?: { id: string }; id?: string }>(
      'POST',
      `${biz}/kitchen-stations`,
      { name, categoryIds: [] },
    );
    stations.push({ id: s.station?.id ?? (s.id as string), name });
  }
});

async function openPrinters(page: Page) {
  // The station map reads the business this device last opened.
  await page.goto(`${SPA}${host.business.base}/dashboard`);
  await page.waitForLoadState('networkidle');
  await page.goto(`${SPA}/device/printers`);
  await expect(page.getByRole('heading', { name: 'Printers', level: 1 })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText('Kitchen stations')).toBeVisible();
  await expect(page.getByText('Out of paper', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await settle(page);
}

test('Printers at 360/412/1280, light and dark, with axe', async ({ browser }) => {
  test.setTimeout(600_000);
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const page = await signedInPage(browser, { width, height: 1600, theme });
      await openPrinters(page);
      await expectNoA11yViolations(page);
      await page.screenshot({ path: `${OUT}printers-${width}-${theme}.png`, fullPage: true });

      await page.getByRole('button', { name: 'Add printer' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Add a printer' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('radio', { name: 'Bluetooth' }).click();
      await expect(dialog.getByText('BlueTooth Printer')).toBeVisible();
      await page.waitForTimeout(300);
      await expectNoA11yViolations(page);
      await page.screenshot({ path: `${OUT}add-printer-${width}-${theme}.png` });
      await page.context().close();
    }
  }
});

test('adding a network printer and a test print go through the transport', async ({
  browser,
}) => {
  const page = await signedInPage(browser, { width: 412, theme: 'light' });
  await openPrinters(page);
  await page.getByRole('button', { name: 'Add printer' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add a printer' });
  await dialog.getByLabel('IP address').fill('192.168.1.77');
  await dialog.getByLabel('Name').fill('Bar printer');
  await dialog.getByRole('button', { name: 'Test print' }).click();
  await expect(page.getByText(/Test page sent to Bar printer/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add printer' }).click();
  await expect(page.getByText('Bar printer', { exact: true })).toBeVisible();
  const stored = await page.evaluate(() => localStorage.getItem('device:device-printers'));
  expect(stored).toContain('192.168.1.77');
  await page.screenshot({ path: `${OUT}printer-added-412-light.png`, fullPage: true });
  await page.context().close();
});

test('the web build explains the print dialog instead', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${SPA}/login`);
  await page.getByLabel('Email').fill(host.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${SPA}/device/printers`);
  await expect(page.getByText(/Receipt printers connect to the/)).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: `${OUT}printers-no-plugin-412-light.png` });
  await context.close();
});
