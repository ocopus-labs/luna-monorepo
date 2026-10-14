import { registerPlugin } from '@capacitor/core';
import type { OcopusStorePlugin } from './definitions';

export * from './definitions';

/**
 * The native plugin. Android only (NAT-12); iOS is NAT-10. No web
 * implementation on purpose: the web build uses IndexedDB and never loads
 * this module.
 */
export const OcopusStore = registerPlugin<OcopusStorePlugin>('OcopusStore');
