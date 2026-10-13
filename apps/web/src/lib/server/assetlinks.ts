import type { ServerEnv } from '$lib/env-schema';

/**
 * `/.well-known/assetlinks.json` (Android App Links, native-apps-brief §4.3,
 * NAT-03): the statement that lets the staff app open `https` links on this
 * domain. Android fetches it when the app is installed and verifies that the
 * named app is signed by one of the listed certificates.
 *
 * Configured per deploy (the domain and the app id are not decided yet):
 * `ANDROID_APP_LINKS_PACKAGE` + `ANDROID_APP_LINKS_SHA256`. Without both, the
 * list is empty, which claims nothing (links stay in the browser).
 */
export interface AssetLinkStatement {
  relation: string[];
  target: { namespace: 'android_app'; package_name: string; sha256_cert_fingerprints: string[] };
}

export function buildAssetLinks(
  env: Pick<ServerEnv, 'ANDROID_APP_LINKS_PACKAGE' | 'ANDROID_APP_LINKS_SHA256'>,
): AssetLinkStatement[] {
  if (!env.ANDROID_APP_LINKS_PACKAGE || env.ANDROID_APP_LINKS_SHA256.length === 0) return [];
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: env.ANDROID_APP_LINKS_PACKAGE,
        sha256_cert_fingerprints: env.ANDROID_APP_LINKS_SHA256,
      },
    },
  ];
}
