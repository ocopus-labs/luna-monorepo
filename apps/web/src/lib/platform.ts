import { parseDistribution, type Distribution } from '@ocopus/client-core';

/**
 * Build-time facts about this build of the web app, set by `vite.config.ts`
 * from the environment at build time (one artefact per target):
 *
 * - `KIT_TARGET`: `node` (adapter-node, SSR; the hosted web app and PWA) or
 *   `spa` (adapter-static, `ssr = false`; the bundle the Tauri and Capacitor
 *   shells embed, tauri-offline-brief §3.1).
 * - `DISTRIBUTION`: `PUBLIC_DISTRIBUTION` (`web|play|appstore|sideload`,
 *   default `web`), native-apps-brief §5.3. An unknown value fails the build.
 *   TODO(NAT-07, native-apps-brief §5.3): store builds hide purchase UI via
 *   `allowsPurchaseUi(DISTRIBUTION)`; nothing reads it yet.
 */
export const KIT_TARGET: 'node' | 'spa' = __OCOPUS_KIT_TARGET__ === 'spa' ? 'spa' : 'node';
export const IS_SPA = KIT_TARGET === 'spa';
export const DISTRIBUTION: Distribution = parseDistribution(__OCOPUS_DISTRIBUTION__);

/**
 * Where a signed-in person lands with nowhere else to go: `/start`. In the
 * app it opens this device's mode (NAT-04); on the web the account
 * dashboard, or the one business a non-owner works at (QA DSH-7).
 */
export const APP_HOME = '/start';
