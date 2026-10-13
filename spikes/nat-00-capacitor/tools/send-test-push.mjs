#!/usr/bin/env node
/**
 * NAT-00 FCM test push over the HTTP v1 API, with no SDK: a service-account
 * JWT (RS256, node:crypto) is exchanged for an OAuth token, then one message
 * is POSTed to projects/<project>/messages:send.
 *
 *   node tools/send-test-push.mjs --token <FCM token from the Spike screen> \
 *     [--key <service-account.json>]   (default: $GOOGLE_APPLICATION_CREDENTIALS)
 *     [--project <id>]                 (default: the key's project_id)
 *     [--title "…"] [--body "…"] [--data-only]
 *
 * The key is a secret: this script reads it, never prints or copies it, and
 * prints neither the JWT nor the access token. Keep the key outside the repo
 * (*service-account*.json is gitignored here as a backstop).
 *
 * The message is high priority on the "nat00" channel (created by the Spike
 * screen on Register) and carries data.sentAt (epoch ms) so the app can log
 * delivery latency in the foreground and tap delay from the tray.
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const token = arg('token');
const keyPath = arg('key', process.env.GOOGLE_APPLICATION_CREDENTIALS);
if (!token || !keyPath) {
  console.error('usage: node tools/send-test-push.mjs --token <fcm token> [--key service-account.json] [--project id] [--data-only]');
  process.exit(2);
}

let sa;
try {
  sa = JSON.parse(readFileSync(keyPath, 'utf8'));
} catch (e) {
  console.error(`cannot read the service-account key (${e.code ?? e.message})`);
  process.exit(2);
}
const project = arg('project', sa.project_id);
const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    }),
  );
  const signature = b64url(createSign('RSA-SHA256').update(`${header}.${claims}`).sign(sa.private_key));
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  const body = await res.json();
  if (!res.ok || !body.access_token) throw new Error(`OAuth token exchange failed: HTTP ${res.status} ${body.error ?? ''} ${body.error_description ?? ''}`);
  return body.access_token;
}

const sentAt = Date.now();
const title = arg('title', 'Luna Spike: test push');
const body = arg('body', `NAT-00 test sent ${new Date(sentAt).toISOString().slice(11, 19)} UTC`);
const message = {
  token,
  data: { nat00: '1', sentAt: String(sentAt), test: flag('data-only') ? 'data' : 'notification' },
  android: {
    priority: 'HIGH',
    ttl: '600s',
    ...(flag('data-only') ? {} : { notification: { channel_id: 'nat00' } }),
  },
  ...(flag('data-only') ? {} : { notification: { title, body } }),
};

try {
  const at = await accessToken();
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${at}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  const out = await res.json();
  if (!res.ok) {
    console.error(`FCM send failed: HTTP ${res.status} ${out.error?.status ?? ''} ${out.error?.message ?? ''}`);
    process.exit(1);
  }
  console.log(`sent ${message.data.test} push at ${new Date(sentAt).toISOString()} (sentAt=${sentAt}) -> ${out.name} in ${Date.now() - sentAt} ms`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
