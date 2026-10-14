import { registerPlugin } from '@capacitor/core';
import type { OcopusPrintPlugin } from './definitions';

export * from './definitions';

/**
 * The native plugin. Android only (NAT-05); iOS LAN printing is NAT-10.
 * No web implementation on purpose: the web build prints through
 * `window.print()` and never loads this module.
 */
export const OcopusPrint = registerPlugin<OcopusPrintPlugin>('OcopusPrint');
