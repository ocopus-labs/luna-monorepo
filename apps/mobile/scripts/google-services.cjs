// @ts-check
/**
 * Firebase config for Android push (NAT-02). `google-services.json` is per
 * environment and never committed (android/.gitignore): `mobile.mjs sync`
 * copies it into android/app/ from `GOOGLE_SERVICES_JSON` (a path) and checks
 * that it has a client for the exact package being built. The
 * google-services Gradle plugin would fail later with a vaguer message.
 *
 * The package is the app id from app-identity.properties plus an optional
 * `applicationIdSuffix` (`--app-id-suffix=.spike` / `MOBILE_APP_ID_SUFFIX`),
 * which exists only so a local build can use a Firebase app registered under
 * another package (the NAT-00 spike's) until the real id is added to the
 * Firebase project. Never ship a suffixed build.
 */

/** `.spike`, `.dev`: a dot and a lower-case Java identifier. */
const SUFFIX = /^\.[a-z][a-z0-9_]*$/;

/**
 * @param {string | undefined} raw
 * @returns {string}
 */
function parseAppIdSuffix(raw) {
  const value = (raw ?? '').trim();
  if (!value) return '';
  if (!SUFFIX.test(value)) {
    throw new Error(`--app-id-suffix must look like ".spike" (got "${value}")`);
  }
  return value;
}

/**
 * The Android packages and the project a google-services.json is for.
 * @param {string} text
 * @returns {{ projectId: string; packages: string[] }}
 */
function readGoogleServices(text) {
  /** @type {any} */
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('google-services.json is not valid JSON');
  }
  const projectId = String(json?.project_info?.project_id ?? '');
  const clients = Array.isArray(json?.client) ? json.client : [];
  const packages = clients
    .map((/** @type {any} */ c) => c?.client_info?.android_client_info?.package_name)
    .filter((/** @type {unknown} */ p) => typeof p === 'string');
  if (!projectId || packages.length === 0) {
    throw new Error('google-services.json has no project id or no Android client');
  }
  return { projectId, packages };
}

/**
 * Throws a clear, actionable error when the file has no client for `packageName`.
 * @param {string} text
 * @param {string} packageName
 * @param {string} appId
 */
function assertGoogleServicesFor(text, packageName, appId) {
  const { projectId, packages } = readGoogleServices(text);
  if (packages.includes(packageName)) return { projectId, packages };
  const spike = packages.find((p) => p.startsWith(`${appId}.`));
  throw new Error(
    [
      `google-services.json (Firebase project ${projectId}) has no Android app "${packageName}".`,
      `It has: ${packages.join(', ')}.`,
      `Fix: in the Firebase console add an Android app with package "${packageName}" to ${projectId},`,
      '  download its google-services.json and point GOOGLE_SERVICES_JSON at it.',
      spike
        ? `For a local push test only: build with --app-id-suffix=${spike.slice(appId.length)} (installs as ${spike}).`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

module.exports = { parseAppIdSuffix, readGoogleServices, assertGoogleServicesFor };
