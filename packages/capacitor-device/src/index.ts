import { registerPlugin } from '@capacitor/core';
import type { OcopusDevicePlugin } from './definitions';

export * from './definitions';

/**
 * The native plugin. Android only for now (NAT-03); iOS (Keychain / Secure
 * Enclave) is NAT-10. There is deliberately no web implementation: in a
 * browser the app uses the web stores, so a call here off-device rejects
 * with Capacitor's "not implemented" error instead of silently storing a
 * token in web storage.
 */
export const OcopusDevice = registerPlugin<OcopusDevicePlugin>('OcopusDevice');
