import { registerPlugin } from '@capacitor/core';
import type { OcopusHubPlugin } from './definitions';

export * from './definitions';

/**
 * The native plugin. Android only (NAT-13). No web implementation on
 * purpose: the browser never talks to the hub and never loads this module.
 */
export const OcopusHub = registerPlugin<OcopusHubPlugin>('OcopusHub');
