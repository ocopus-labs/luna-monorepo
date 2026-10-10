import pg from 'pg';
import { expect, type Page } from '@playwright/test';
import { owner, type Owner } from './catalog-fixtures';
import { PASSWORD, enableTwoFactor, passConsent, totp } from './support';

/**
 * Platform admin console fixtures (platform-admin brief §8, §9, §10). A super
 * admin is a fresh test user promoted in the dev DB with two-step verification
 * turned on through the real API (the console refuses to open without it).
 * Every helper that changes a shared row has a matching restore.
 */

export async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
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

export interface Admin extends Owner {
  secret: string;
}

export async function superAdmin(
  tag: string,
  name: string,
  business = 'Admin Desk',
): Promise<Admin> {
  const host = await owner(tag, business);
  await db((c) =>
    c.query("update users set role = 'super_admin', name = $2 where email = $1", [
      host.email,
      name,
    ]),
  );
  const { secret } = await enableTwoFactor(host.email);
  return { ...host, secret };
}

/** Undo `superAdmin`: the account goes back to a plain user. */
export async function demote(email: string): Promise<void> {
  await db((c) => c.query("update users set role = 'user' where email = $1", [email]));
}

/** Sign in through the login page, including the two-step code. */
export async function signInAdmin(page: Page, admin: { email: string; secret: string }) {
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(admin.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel(/^Authentication code/).pressSequentially(totp(admin.secret));
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  await passConsent(page);
}

/** Answer the step-up prompt with the current code (D15). */
export async function stepUp(page: Page, secret: string) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  // A code used at sign-in can't be replayed in the same 30 s window.
  await page.waitForTimeout(31_000 - (Date.now() % 30_000));
  await dialog.getByLabel('Authenticator code').pressSequentially(totp(secret));
  await expect(dialog).toBeHidden();
}

/** Maintenance straight in the DB (restore helper); the API reads it within ~6 s. */
export async function maintenanceOff(): Promise<void> {
  await db((c) =>
    c.query("update platform_settings set value = 'false' where key = 'platform.maintenance_mode'"),
  );
}

/** The business's live subscription row. */
export async function liveRowOf(businessId: string) {
  return db(async (c) => {
    const r = await c.query(
      `select s.id, s.status, s.source, p.slug, s.comp_until
         from subscriptions s join subscription_plans p on p.id = s.plan_id
        where s.restaurant_id = $1 and s.status in ('trialing','active','past_due','on_hold')`,
      [businessId],
    );
    return r.rows[0] as { id: string; status: string; source: string; slug: string } | undefined;
  });
}

/** Platform audit actions written for a target or business since `since`. */
export async function platformActions(
  since: Date,
  filter: { restaurantId?: string; targetId?: string },
) {
  return db(async (c) => {
    const r = await c.query(
      `select action, reason from platform_audit_logs
        where created_at >= ($1::timestamptz at time zone 'UTC') and ($2::text is null or restaurant_id = $2) and ($3::text is null or target_id = $3)
        order by created_at`,
      [since.toISOString(), filter.restaurantId ?? null, filter.targetId ?? null],
    );
    return r.rows as { action: string; reason: string | null }[];
  });
}
