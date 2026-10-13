// @ts-check
/**
 * Reads `app-identity.properties`, the one place appId / appName / the App
 * Links host are set (NAT-01 / D-N19). CommonJS on purpose: the Capacitor CLI
 * transpiles capacitor.config.ts to CommonJS and `require`s what it imports,
 * and the ESM build script (scripts/mobile.mjs) can import CommonJS too.
 * Gradle reads the same file in android/app/build.gradle.
 */
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const IDENTITY_FILE = join(__dirname, '..', 'app-identity.properties');

/** @param {string} text */
function parseProperties(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const at = line.search(/[=:]/);
    if (at <= 0) continue;
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

/** Reverse-DNS, at least two segments, each starting with a letter (Android's rule). */
const APP_ID = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * @param {string} text
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ appId: string; appName: string; appLinkHost: string }}
 */
function parseIdentity(text, env = {}) {
  const props = parseProperties(text);
  const appId = props.appId ?? '';
  const appName = props.appName ?? '';
  const appLinkHost = (env.MOBILE_APP_LINK_HOST || props.appLinkHost || '').trim().toLowerCase();
  if (!APP_ID.test(appId)) {
    throw new Error(`app-identity.properties: appId "${appId}" is not a valid applicationId`);
  }
  if (!appName) throw new Error('app-identity.properties: appName is empty');
  if (!HOST.test(appLinkHost)) {
    throw new Error(`app-identity.properties: appLinkHost "${appLinkHost}" is not a host name`);
  }
  return { appId, appName, appLinkHost };
}

/** @param {Record<string, string | undefined>} [env] */
function readIdentity(env = process.env) {
  return parseIdentity(readFileSync(IDENTITY_FILE, 'utf8'), env);
}

module.exports = { IDENTITY_FILE, parseProperties, parseIdentity, readIdentity };
