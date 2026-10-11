import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page, type Route } from '@playwright/test';
import { owner } from '../e2e/catalog-fixtures';
import { demote, superAdmin, signInAdmin, type Admin } from '../e2e/admin-fixtures';
import { billingState, stubBusinessBilling } from '../e2e/billing-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of Razorpay phase A, our own GST invoices
 * (billing-razorpay brief WEB-RZP-04/05, BE-INV-09): the owner's invoice
 * list (ours with a credit note, and a Dodo-era charge), the empty list, the
 * billing details with field errors, and the admin invoices list, at
 * 375/1280, light and dark, as `pinvNN-<state>-<width>-<theme>.png`.
 *
 * The owner, business and admin are real (dev API); the invoice reads are
 * network stubs shaped exactly like the API's (numbers and descriptions as
 * PlatformInvoiceService issues them), since the fake gateway's checkout
 * needs a Dodo product on the plan. The billing-details errors are the real
 * form's validation.
 *
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts platform-invoices
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/platform-invoices/', import.meta.url),
);
const WIDTHS = [375, 1280] as const;
const THEMES = ['light', 'dark'] as const;

interface State {
  name: string;
  path: string;
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<void>;
}

async function shoot(page: Page, states: State[]) {
  mkdirSync(OUT, { recursive: true });
  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(state.path);
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        await state.act?.(page);
        await page.waitForTimeout(350);
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
  }
}

const json = (r: Route, body: unknown) =>
  r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** A document as `PlatformInvoiceService.summary` returns it. */
function doc(over: Record<string, unknown>) {
  return {
    kind: 'invoice',
    supplyFrom: null,
    supplyTo: null,
    currency: 'INR',
    taxablePaise: 69_900,
    taxPaise: 12_582,
    totalPaise: 82_482,
    ...over,
  };
}

/** Two charges invoiced by us (one partly refunded) and one Dodo-era charge. */
function invoices() {
  const charge = (id: string, days: number, document: unknown, extra = {}) => ({
    id,
    status: 'succeeded',
    paidAt: iso(days),
    createdAt: iso(days),
    amountPaise: 82_482,
    taxPaise: 12_582,
    refundedPaise: 0,
    currency: 'INR',
    issuer: 'ocopus',
    invoiceUrl: null,
    document,
    creditNotes: [],
    ...extra,
  });
  return {
    invoices: [
      charge(
        'pay-2',
        -2,
        doc({
          id: 'inv-2',
          number: 'OC/26-27/000002',
          issuedAt: iso(-2),
          description: 'ocopus Growth plan, monthly, 9 Oct – 8 Nov 2026',
        }),
      ),
      charge(
        'pay-1',
        -32,
        doc({
          id: 'inv-1',
          number: 'OC/26-27/000001',
          issuedAt: iso(-32),
          description: 'ocopus Growth plan, monthly, 9 Sept – 8 Oct 2026',
        }),
        {
          refundedPaise: 41_241,
          creditNotes: [
            doc({
              id: 'cn-1',
              kind: 'credit_note',
              number: 'OCCN/26-27/00001',
              issuedAt: iso(-25),
              description: 'Refund against OC/26-27/000001',
              taxablePaise: 34_950,
              taxPaise: 6_291,
              totalPaise: 41_241,
            }),
          ],
        },
      ),
      {
        ...charge('pay-0', -62, null),
        amountPaise: 294_882,
        taxPaise: 44_982,
        issuer: 'dodo',
        invoiceUrl: 'https://test.dodopayments.com/invoices/inv_demo',
      },
    ],
    nextCursor: null,
  };
}

const SAVED_DETAILS = {
  details: {
    legalName: 'Bandra Social Hospitality LLP',
    gstin: '27AAPFU0939F1ZV',
    stateCode: '27',
    addressLine1: '14 Hill Road, Bandra West',
    city: 'Mumbai',
    pincode: '400050',
    prefilled: false,
  },
};

const ADMIN_ROWS = () => {
  const row = (over: Record<string, unknown>) => ({
    kind: 'invoice',
    financialYear: '2026-27',
    businessType: 'restaurant',
    originalNumber: null,
    b2b: true,
    supplyType: 'inter',
    placeOfSupplyState: '27',
    placeOfSupplyName: 'Maharashtra',
    taxablePaise: 69_900,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 12_582,
    totalPaise: 82_482,
    currency: 'INR',
    einvoiceStatus: 'not_required',
    emailedAt: null,
    ...over,
  });
  return {
    invoices: [
      row({
        id: 'a5',
        number: 'OC/26-27/000005',
        issuedAt: iso(-1),
        businessId: 'b1',
        businessName: 'Indiranagar Social',
        businessSlug: 'indiranagar-social',
        supplyType: 'intra',
        placeOfSupplyState: '29',
        placeOfSupplyName: 'Karnataka',
        taxablePaise: 119_900,
        cgstPaise: 10_791,
        sgstPaise: 10_791,
        igstPaise: 0,
        totalPaise: 141_482,
      }),
      row({
        id: 'a4',
        number: 'OC/26-27/000004',
        issuedAt: iso(-2),
        businessId: 'b2',
        businessName: 'Bandra Social',
        businessSlug: 'bandra-social',
      }),
      row({
        id: 'a3',
        kind: 'credit_note',
        number: 'OCCN/26-27/00001',
        originalNumber: 'OC/26-27/000001',
        issuedAt: iso(-25),
        businessId: 'b2',
        businessName: 'Bandra Social',
        businessSlug: 'bandra-social',
        taxablePaise: 34_950,
        igstPaise: 6_291,
        totalPaise: 41_241,
      }),
      row({
        id: 'a2',
        number: 'OC/26-27/000002',
        issuedAt: iso(-29),
        businessId: 'b3',
        businessName: 'Juhu Truck',
        businessSlug: 'juhu-truck',
        businessType: 'food_truck',
        b2b: false,
        taxablePaise: 29_900,
        igstPaise: 5_382,
        totalPaise: 35_282,
      }),
      row({
        id: 'a1',
        number: 'OC/26-27/000001',
        issuedAt: iso(-32),
        businessId: 'b2',
        businessName: 'Bandra Social',
        businessSlug: 'bandra-social',
      }),
    ],
    nextCursor: null,
    totals: {
      count: 5,
      taxablePaise: 69_900 + 119_900 + 29_900 + 69_900 - 34_950,
      cgstPaise: 10_791,
      sgstPaise: 10_791,
      igstPaise: 12_582 + 5_382 + 12_582 - 6_291,
      totalPaise: 82_482 + 141_482 + 35_282 + 82_482 - 41_241,
    },
  };
};

let admin: Admin;
test.beforeAll(async () => {
  admin = await superAdmin('pinv-shots', 'Meera Iyer', 'Admin Desk');
});
test.afterAll(async () => {
  if (admin) await demote(admin.email);
});

test('pinv owner invoices and billing details', async ({ page }) => {
  test.setTimeout(1_200_000);
  const host = await owner('pinv', 'Bandra Social');
  await signIn(page, host.email);
  await passConsent(page);
  const id = host.business.id;
  const path = `${host.business.base}/settings/billing`;
  const stub =
    (state: Parameters<typeof billingState>[1], list: () => unknown, details?: () => unknown) =>
    (p: Page) =>
      stubBusinessBilling(p, id, {
        subscription: () => billingState(id, state),
        invoices: list,
        details: details ?? (() => SAVED_DETAILS),
        taxExclusive: true,
      });
  const toSection = (heading: string) => async (p: Page) => {
    await p.getByRole('heading', { name: heading, exact: true }).scrollIntoViewIfNeeded();
  };

  await shoot(page, [
    {
      name: 'pinv01-invoices',
      path,
      setup: stub('active', invoices),
      act: toSection('Invoices'),
    },
    {
      name: 'pinv02-empty',
      path,
      setup: stub('trial', () => ({ invoices: [], nextCursor: null })),
      act: toSection('Invoices'),
    },
    {
      name: 'pinv03-details-errors',
      path,
      setup: stub(
        'active',
        () => ({ invoices: [], nextCursor: null }),
        () => ({
          details: {
            legalName: 'Bandra Social Hospitality LLP',
            gstin: null,
            stateCode: '27',
            addressLine1: null,
            city: null,
            pincode: '400050',
            prefilled: false,
          },
        }),
      ),
      act: async (p) => {
        const form = p.locator('form').filter({ hasText: 'Save billing details' });
        const save = form.getByRole('button', { name: 'Save billing details' });
        // Hydration can drop an early fill: retry until the form is dirty.
        for (let i = 0; i < 10 && !(await save.isEnabled()); i++) {
          await form.getByLabel('GSTIN', { exact: true }).fill('29AAACO1234A1Z2');
          await p.waitForTimeout(500);
        }
        await save.click({ timeout: 10_000 });
        await form.getByText('Your GSTIN is registered in Karnataka').waitFor({ timeout: 10_000 });
        await form.scrollIntoViewIfNeeded();
      },
    },
  ]);
});

test('pinv admin invoices', async ({ page }) => {
  test.setTimeout(600_000);
  await signInAdmin(page, admin);
  await shoot(page, [
    {
      name: 'pinv04-admin-list',
      path: '/admin/invoices',
      setup: (p) => p.route('**/api/v1/admin/billing/invoices*', (r) => json(r, ADMIN_ROWS())),
    },
    {
      name: 'pinv05-admin-empty',
      path: '/admin/invoices?kind=credit_note',
      setup: (p) =>
        p.route('**/api/v1/admin/billing/invoices*', (r) =>
          json(r, {
            invoices: [],
            nextCursor: null,
            totals: {
              count: 0,
              taxablePaise: 0,
              cgstPaise: 0,
              sgstPaise: 0,
              igstPaise: 0,
              totalPaise: 0,
            },
          }),
        ),
    },
  ]);
});
