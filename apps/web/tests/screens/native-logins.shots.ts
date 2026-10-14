import { generateKeyPairSync, randomBytes, createHash, sign, type KeyObject } from 'node:crypto';
import { expect, request as playwrightRequest, test, type Page } from '@playwright/test';
import {
  DEVICE_HEADERS,
  TWO_FACTOR_PENDING_HEADER,
  deviceSigningPayload,
} from '@ocopus/domain/browser';
import { owner } from '../e2e/catalog-fixtures';
import { API_URL, BASE_URL, PASSWORD, enableTwoFactor, totp } from '../e2e/support';

/**
 * Sign-in in the native apps without cookies (TAURI-07 shared design,
 * tauri-offline-brief §3.3): the `KIT_TARGET=spa` build in a browser on
 * another origin than the API, so it authenticates with the device-bound
 * bearer session like the Android app does.
 *
 *   PUBLIC_API_BASE=http://localhost:3090 pnpm --filter web build:spa   (served on :5191)
 *   (API :3090) NATIVE_APP_ORIGINS=http://localhost:5191, FRONTEND_URL=http://localhost:5190
 *   (web dev :5190, cookie auth) API_PROXY_TARGET=http://localhost:3090
 *   E2E_SPA_URL=http://localhost:5191 E2E_BASE_URL=http://localhost:5190 E2E_API_URL=http://localhost:3090 \
 *     pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts native-logins.shots.ts
 */

const SPA = (process.env.E2E_SPA_URL ?? 'http://localhost:5191').replace(/\/$/, '');
const NATIVE_ORIGIN = new URL(SPA).origin;

async function signInSpa(page: Page, email: string) {
  await page.goto(`${SPA}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function apiCookies(page: Page) {
  return (await page.context().cookies(API_URL)).filter((c) => c.name.includes('session'));
}

test('SPA: password + TOTP ends in a device-bound bearer session (no cookie)', async ({ page }) => {
  test.setTimeout(180_000);
  const host = await owner('nl-totp', 'QA Native Login Cafe');
  const { secret } = await enableTwoFactor(host.email);

  const pendingSeen: string[] = [];
  const carried: (string | null)[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/auth/sign-in/email')) {
      const v = r.headers()[TWO_FACTOR_PENDING_HEADER];
      if (v) pendingSeen.push(v);
    }
  });
  page.on('request', (r) => {
    if (r.url().includes('/api/auth/two-factor/verify-totp')) {
      carried.push(r.headers()[TWO_FACTOR_PENDING_HEADER] ?? null);
    }
  });

  await signInSpa(page, host.email);
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  // The app has no "trust this device" (the device key already identifies it).
  await expect(page.getByText('Trust this device for 30 days')).toHaveCount(0);
  expect(pendingSeen).toHaveLength(1);

  await page.getByLabel(/^Authentication code/).pressSequentially(totp(secret));
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  expect(carried[0]).toBe(pendingSeen[0]);

  const stored = await page.evaluate(() => ({
    token: localStorage.getItem('device:native-session-token'),
    device: localStorage.getItem('device:native-device-id'),
  }));
  expect(stored.token).toBeTruthy();
  expect(stored.device).toBeTruthy();
  expect(await apiCookies(page)).toEqual([]);

  // The session works for the account screens.
  await page.goto(`${SPA}/dashboard`);
  await expect(page.getByText('QA Native Login Cafe').first()).toBeVisible();
});

test('SPA: a backup code finishes the second step too', async ({ page }) => {
  test.setTimeout(180_000);
  const host = await owner('nl-backup', 'QA Native Backup Cafe');
  const { backupCodes } = await enableTwoFactor(host.email);
  await signInSpa(page, host.email);
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  await page.getByRole('button', { name: 'Use a backup code instead' }).click();
  await page.getByLabel('Backup code').fill(backupCodes[0]!);
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  expect(await apiCookies(page)).toEqual([]);
});

test('SPA: a CSV export is fetched with the bearer session and saved', async ({ page }) => {
  test.setTimeout(180_000);
  const host = await owner('nl-export', 'QA Native Export Cafe');
  await signInSpa(page, host.email);
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });

  const exportRequests: { auth: string | null; cookie: string | null; sig: string | null }[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(API_URL) && r.url().includes('/export')) {
      const h = r.headers();
      exportRequests.push({
        auth: h.authorization ?? null,
        cookie: h.cookie ?? null,
        sig: h[DEVICE_HEADERS.signature] ?? null,
      });
    }
  });
  // Finance › Exports: the payments CSV is a plain `<a href="<api>/…/export" download>`.
  await page.goto(`${SPA}${host.business.base}/exports`);
  const exportButton = page
    .getByRole('region', { name: 'Payments' })
    .getByRole('link', { name: 'Download CSV', exact: true });
  await expect(exportButton).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const body = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  // The header row of the real export (an empty period still has it).
  expect(body.split(/\r?\n/)[0]!.length).toBeGreaterThan(10);
  expect(exportRequests[0]?.auth).toMatch(/^Bearer /);
  expect(exportRequests[0]?.sig).toBeTruthy();
  expect(exportRequests[0]?.cookie).toBeNull();
  // Not followed as a link: the page didn't leave the app.
  expect(new URL(page.url()).origin).toBe(SPA);
});

test('web: cookie sign-in with TOTP is unchanged', async ({ page }) => {
  test.setTimeout(180_000);
  const host = await owner('nl-web', 'QA Native Web Cafe');
  const { secret } = await enableTwoFactor(host.email);
  await page.goto(`${BASE_URL}/login`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await page.getByLabel('Email').fill(host.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
  await expect(page.getByText('Trust this device for 30 days')).toBeVisible();
  await page.getByLabel(/^Authentication code/).pressSequentially(totp(secret));
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });
  const cookies = await page.context().cookies(BASE_URL);
  expect(cookies.some((c) => c.name.includes('session_token'))).toBe(true);
  const stored = await page.evaluate(() => localStorage.getItem('device:native-session-token'));
  expect(stored).toBeNull();
});

// ── Google through the system browser, with a test double for Google ──

/** A phone signing in for the first time: an enrolling P-256 key, like the Android app. */
function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  let id: string | null = null;
  const headers = (method: string, path: string, key: KeyObject = privateKey) => {
    const deviceId = id ?? 'enroll';
    const timestamp = String(Date.now());
    const signature = sign(
      'sha256',
      Buffer.from(deviceSigningPayload({ deviceId, timestamp, method, path })),
      { key, dsaEncoding: 'ieee-p1363' },
    ).toString('base64url');
    return {
      origin: NATIVE_ORIGIN,
      [DEVICE_HEADERS.id]: deviceId,
      [DEVICE_HEADERS.timestamp]: timestamp,
      [DEVICE_HEADERS.signature]: signature,
      ...(id ? {} : { [DEVICE_HEADERS.key]: `p256:${spki}`, [DEVICE_HEADERS.platform]: 'android' }),
    };
  };
  return {
    async post(path: string, body: unknown, token?: string) {
      return fetch(`${API_URL}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...headers('POST', path),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    },
    async get(path: string, token: string) {
      return fetch(`${API_URL}${path}`, {
        headers: { ...headers('GET', path), authorization: `Bearer ${token}` },
      });
    },
    adopt(deviceId: string) {
      id = deviceId;
    },
  };
}

test('native Google: start → browser → one-time code → device-bound exchange (Google stubbed)', async () => {
  test.setTimeout(180_000);
  const host = await owner('nl-google', 'QA Native Google Cafe');
  const device = phone();
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  // 1. The app starts the flow (device-signed).
  const started = await device.post('/api/auth/native/oauth/start', {
    provider: 'google',
    codeChallenge: challenge,
    redirectUri: 'com.ocopuslabs.luna://auth/callback',
  });
  expect(started.status).toBe(200);
  const { url } = (await started.json()) as { url: string };
  expect(url).toContain('/api/auth/native/oauth/begin?flow=');
  // An unsigned start (a browser) is refused; so is a foreign callback.
  const unsigned = await fetch(`${API_URL}/api/auth/native/oauth/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE_URL },
    body: JSON.stringify({ provider: 'google', codeChallenge: challenge, redirectUri: 'com.ocopuslabs.luna://auth/callback' }),
  });
  expect(unsigned.status).toBe(403);
  const foreign = await device.post('/api/auth/native/oauth/start', {
    provider: 'google',
    codeChallenge: challenge,
    redirectUri: 'evil://auth/callback',
  });
  expect(foreign.status).toBe(400);

  // 2. The system browser opens it: Better Auth's Google sign-in starts,
  //    with the registered redirect URI (the API's own callback).
  const browser = await playwrightRequest.newContext();
  const flowPath = new URL(url).pathname + new URL(url).search;
  const begin = await browser.get(`${API_URL}${flowPath}`, { maxRedirects: 0 });
  expect(begin.status()).toBe(302);
  const google = new URL(begin.headers().location!);
  expect(google.host).toBe('accounts.google.com');
  expect(google.searchParams.get('redirect_uri')).toMatch(/\/api\/auth\/callback\/google$/);

  // 3. Test double for Google: the browser ends up signed in on the API
  //    origin (what /api/auth/callback/google does), after the flow began.
  const signIn = await browser.post(`${API_URL}/api/auth/sign-in/email`, {
    headers: { origin: BASE_URL },
    data: { email: host.email, password: PASSWORD },
  });
  expect(signIn.ok()).toBe(true);
  const flowId = new URL(url).searchParams.get('flow')!;
  const finish = await browser.get(`${API_URL}/api/auth/native/oauth/finish?flow=${flowId}`, {
    maxRedirects: 0,
  });
  expect(finish.status()).toBe(302);
  const callback = finish.headers().location!;
  expect(callback.startsWith('com.ocopuslabs.luna://auth/callback?code=')).toBe(true);
  expect(callback).not.toMatch(/token/i);
  const code = new URL(callback).searchParams.get('code')!;
  // The browser's session only carried the sign-in: it is gone.
  const browserSession = await browser.get(`${API_URL}/api/auth/get-session`);
  expect(await browserSession.json()).toBeNull();
  // The flow is single use.
  const again = await browser.get(`${API_URL}/api/auth/native/oauth/finish?flow=${flowId}`, {
    maxRedirects: 0,
  });
  expect(again.status()).toBe(400);
  await browser.dispose();

  // 4. Another device can't use the code (and burns it).
  const thief = phone();
  const stolen = await thief.post('/api/auth/native/oauth/exchange', { code, codeVerifier: verifier });
  expect(stolen.status).toBe(401);
  expect(((await stolen.json()) as { code: string }).code).toBe('NATIVE_SIGN_IN_INVALID');

  // 5. So the flow runs again, and this time the right device exchanges it.
  const second = await device.post('/api/auth/native/oauth/start', {
    provider: 'google',
    codeChallenge: challenge,
    redirectUri: 'com.ocopuslabs.luna://auth/callback',
  });
  const url2 = ((await second.json()) as { url: string }).url;
  const browser2 = await playwrightRequest.newContext();
  await browser2.get(`${API_URL}${new URL(url2).pathname}${new URL(url2).search}`, {
    maxRedirects: 0,
  });
  await browser2.post(`${API_URL}/api/auth/sign-in/email`, {
    headers: { origin: BASE_URL },
    data: { email: host.email, password: PASSWORD },
  });
  const finish2 = await browser2.get(
    `${API_URL}/api/auth/native/oauth/finish?flow=${new URL(url2).searchParams.get('flow')}`,
    { maxRedirects: 0 },
  );
  const code2 = new URL(finish2.headers().location!).searchParams.get('code')!;
  await browser2.dispose();

  // A wrong verifier burns it too.
  const wrongVerifier = await device.post('/api/auth/native/oauth/exchange', {
    code: code2,
    codeVerifier: randomBytes(32).toString('base64url'),
  });
  expect(wrongVerifier.status).toBe(401);

  // 6. Third flow: the right device, the right verifier.
  const third = await device.post('/api/auth/native/oauth/start', {
    provider: 'google',
    codeChallenge: challenge,
    redirectUri: 'com.ocopuslabs.luna://auth/callback',
  });
  const url3 = ((await third.json()) as { url: string }).url;
  const browser3 = await playwrightRequest.newContext();
  await browser3.get(`${API_URL}${new URL(url3).pathname}${new URL(url3).search}`, {
    maxRedirects: 0,
  });
  await browser3.post(`${API_URL}/api/auth/sign-in/email`, {
    headers: { origin: BASE_URL },
    data: { email: host.email, password: PASSWORD },
  });
  const finish3 = await browser3.get(
    `${API_URL}/api/auth/native/oauth/finish?flow=${new URL(url3).searchParams.get('flow')}`,
    { maxRedirects: 0 },
  );
  const code3 = new URL(finish3.headers().location!).searchParams.get('code')!;
  await browser3.dispose();

  const exchanged = await device.post('/api/auth/native/oauth/exchange', {
    code: code3,
    codeVerifier: verifier,
  });
  expect(exchanged.status).toBe(200);
  const token = exchanged.headers.get('set-auth-token');
  const deviceId = exchanged.headers.get('x-ocopus-device-id');
  expect(token).toBeTruthy();
  expect(deviceId).toBeTruthy();
  expect(((await exchanged.json()) as { user: { email: string } }).user.email).toBe(host.email);

  // Replay: single use.
  const replay = await device.post('/api/auth/native/oauth/exchange', {
    code: code3,
    codeVerifier: verifier,
  });
  expect(replay.status).toBe(401);

  // The bearer session works, signed by the registered device.
  device.adopt(deviceId!);
  const session = await device.get('/api/auth/get-session', token!);
  expect(((await session.json()) as { user: { email: string } }).user.email).toBe(host.email);
});

test('bearer: turning two-step verification on and off from Account rotates the device-bound token', async () => {
  test.setTimeout(120_000);
  const host = await owner('nl-2fa-settings', 'QA Native 2FA Cafe');
  const device = phone();
  const signedIn = await device.post('/api/auth/sign-in/email', {
    email: host.email,
    password: PASSWORD,
  });
  expect(signedIn.status).toBe(200);
  let token = signedIn.headers.get('set-auth-token')!;
  device.adopt(signedIn.headers.get('x-ocopus-device-id')!);

  const enabled = await device.post('/api/auth/two-factor/enable', { password: PASSWORD }, token);
  expect(enabled.status).toBe(200);
  const { totpURI } = (await enabled.json()) as { totpURI: string };
  const secret = new URL(totpURI).searchParams.get('secret')!;
  const verified = await device.post('/api/auth/two-factor/verify-totp', { code: totp(secret) }, token);
  expect(verified.status).toBe(200);
  // Better Auth replaces the session when 2FA turns on: the app gets the new token.
  const rotated = verified.headers.get('set-auth-token');
  expect(rotated).toBeTruthy();
  expect(rotated).not.toBe(token);
  const stale = await device.get('/api/auth/get-session', token);
  expect(await stale.json()).toBeNull();
  token = rotated!;
  const fresh = (await (await device.get('/api/auth/get-session', token)).json()) as {
    user: { twoFactorEnabled: boolean };
  };
  expect(fresh.user.twoFactorEnabled).toBe(true);

  const disabled = await device.post('/api/auth/two-factor/disable', { password: PASSWORD }, token);
  expect(disabled.status).toBe(200);
  token = disabled.headers.get('set-auth-token')!;
  const after = (await (await device.get('/api/auth/get-session', token)).json()) as {
    user: { twoFactorEnabled: boolean };
  };
  expect(after.user.twoFactorEnabled).toBe(false);

  // Sign-out revokes the session server-side.
  const out = await device.post('/api/auth/sign-out', {}, token);
  expect(out.status).toBe(200);
  expect(await (await device.get('/api/auth/get-session', token)).json()).toBeNull();
});
