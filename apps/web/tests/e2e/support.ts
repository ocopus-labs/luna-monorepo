import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, type Page } from '@playwright/test';
import pg from 'pg';

export const API_URL = process.env.E2E_API_URL ?? 'http://localhost:3000';
export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
export const PASSWORD = 'qa-e2e-pass-2026';

export function uniqueEmail(tag: string): string {
  return `qa.e2e+${tag}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@example.test`;
}

/** The latest one-time code Better Auth stored for this email (`<type>-otp-<email>`). */
export async function readOtp(
  email: string,
  type: 'email-verification' | 'forget-password' = 'email-verification',
): Promise<string> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    for (let i = 0; i < 20; i++) {
      const res = await client.query<{ value: string }>(
        'select value from verification where identifier = $1 order by "createdAt" desc limit 1',
        [`${type}-otp-${email}`],
      );
      const value = res.rows[0]?.value;
      if (value) return value.split(':')[0] ?? '';
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`No ${type} code for ${email}`);
  } finally {
    await client.end();
  }
}

/**
 * Test-only: switch features on for a business directly, past the free
 * plan's extra-feature slots (three for a restaurant). A dine-in suite needs
 * tables, menu, reservations, QR ordering and team together, which only a
 * paid plan allows through Settings.
 */
export async function grantFeatures(businessId: string, slugs: readonly string[]): Promise<void> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    await client.query(
      'update restaurants set enabled_features = array(select distinct unnest(enabled_features || $2::text[])) where id = $1',
      [businessId, slugs],
    );
  } finally {
    await client.end();
  }
}

/**
 * Test-only: the invitation link's token. The API stores only its SHA-256 and
 * sends the raw token by email, which e2e can't read, so this mints a fresh
 * token for the invitation (as a resend would) and returns it.
 */
export async function inviteToken(invitationId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    const res = await client.query('update team_invitations set token_hash = $2 where id = $1', [
      invitationId,
      createHash('sha256').update(token).digest('hex'),
    ]);
    if (res.rowCount !== 1) throw new Error(`No invitation ${invitationId}`);
    return token;
  } finally {
    await client.end();
  }
}

async function auth(path: string, body: unknown): Promise<void> {
  // Better Auth limits sign-ups and OTP sends per IP; a suite that creates
  // several users waits out the window instead of failing.
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${API_URL}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify(body),
    });
    if (response.status === 429 && attempt < 6) {
      const wait = Number(response.headers.get('retry-after') ?? 20);
      await new Promise((r) => setTimeout(r, (Math.min(wait, 60) + 1) * 1000));
      continue;
    }
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return;
  }
}

/** A verified user, created through the API (the UI path has its own test). */
export async function createVerifiedUser(tag: string): Promise<{ email: string; name: string }> {
  const email = uniqueEmail(tag);
  const name = `QA E2E ${tag}`;
  await auth('/sign-up/email', { name, email, password: PASSWORD });
  await auth('/email-otp/send-verification-otp', { email, type: 'email-verification' });
  await auth('/email-otp/verify-email', { email, otp: await readOtp(email) });
  return { email, name };
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

/** Accept the consent step if it shows (users created through the API have none). */
export async function passConsent(page: Page): Promise<void> {
  if (new URL(page.url()).pathname === '/consent') {
    await page.getByRole('button', { name: 'I’ve read this, continue' }).click();
    await page.waitForURL((url) => url.pathname !== '/consent');
    // The way back reloads everything (invalidateAll): let it land before
    // the test navigates again, or its goto aborts that one.
    await page.waitForLoadState('networkidle');
  }
}

const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/** axe on the current page: no serious or critical violations (PRD 00 G6). */
export async function expectNoA11yViolations(page: Page): Promise<void> {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (ctx?: unknown) => Promise<{
            violations: {
              id: string;
              impact: string;
              nodes: { target: string[]; html: string }[];
            }[];
          }>;
        };
      }
    ).axe;
    const result = await axe.run(document);
    return result.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map(
        (v) =>
          `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(', ')}`,
      );
  });
  expect(violations).toEqual([]);
}

/**
 * The dev API rate-limits by IP (15/s, 100/10 s), and a whole suite from one
 * machine can trip it. If the page shows the rate-limited state, wait out
 * `Retry-After` and reload; the state itself is what users see (00 §7).
 */
export async function settle(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const limited = page.getByText(/Too many requests\. Try again in (\d+)s/).first();
    if (!(await limited.isVisible().catch(() => false))) return;
    const seconds = Number((await limited.textContent())?.match(/(\d+)s/)?.[1] ?? 30);
    await page.waitForTimeout((seconds + 1) * 1000);
    await page.reload();
    await page.waitForLoadState('networkidle');
  }
}

/** The current 6-digit TOTP for a base32 secret (RFC 6238, SHA-1, 30 s). */
export function totp(secret: string, at: number = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Turn on two-step verification for a user through the real API. */
export async function enableTwoFactor(
  email: string,
  password = PASSWORD,
): Promise<{ secret: string; backupCodes: string[] }> {
  const post = (path: string, body: unknown, cookie = '') =>
    fetch(`${API_URL}/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: BASE_URL,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const signIn = await post('/sign-in/email', { email, password });
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const enabled = (await (await post('/two-factor/enable', { password }, cookie)).json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  const secret = new URL(enabled.totpURI).searchParams.get('secret') ?? '';
  const verified = await post('/two-factor/verify-totp', { code: totp(secret) }, cookie);
  if (!verified.ok) throw new Error(`verify-totp: ${verified.status}`);
  return { secret, backupCodes: enabled.backupCodes };
}

/**
 * The number the UI shows for an order (BE-ORD-11): the day's call number,
 * or the order number's last part for orders without one.
 */
export function callOf(o: { orderNumber: string; dailyNumber?: number | null }): string {
  return o.dailyNumber ? String(o.dailyNumber) : (o.orderNumber.split('-').at(-1) ?? o.orderNumber);
}

/** A name that starts with "Order <n>" and doesn't run on into a longer number. */
export const orderName = (o: { orderNumber: string; dailyNumber?: number | null }): RegExp =>
  new RegExp(`^Order ${callOf(o)}(?![0-9A-Za-z])`);

/**
 * Wait until the business shell finished saving this business for offline
 * (OFF-04 readiness, remembered in `device:offline-readiness`). Navigating
 * away earlier cuts the background save short. Perf PR 4: the save waits for
 * the screen to settle and skips families the device saved in the last 10
 * minutes, so a test can't wait for a particular family's request instead.
 */
export async function offlineSaveDone(page: Page, businessId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const raw = localStorage.getItem('device:offline-readiness');
          if (!raw) return false;
          const all = (JSON.parse(raw) as { v?: Record<string, { ready?: boolean }> }).v;
          return all?.[id]?.ready === true;
        }, businessId),
      { timeout: 60_000 },
    )
    .toBe(true);
}
