import { browserStorage, readFlag, writeFlag } from '@ocopus/client-core';
import { hubLink } from './hub.svelte';

/**
 * Printing as the safety net (LAN-02, offline-write-brief §10.7): offline,
 * a till always prints its KOTs at the station printers. Only while the
 * outlet hub is authority and this till reaches it (the kitchen screens get
 * every order through it) may a setting on this device turn that off; the
 * default is on. With the hub lost, printing is forced on whatever the
 * setting says.
 */

/** This device's choice: print KOTs here even while the hub is healthy (default true). */
export function printKotsWithHub(): boolean {
  return !readFlag(browserStorage(), 'hubSkipTillKot');
}

export function setPrintKotsWithHub(on: boolean): void {
  writeFlag(browserStorage(), 'hubSkipTillKot', !on);
}

/** Should an offline KOT print at this till right now? */
export function printKotAtTill(): boolean {
  if (!hubLink.hubAuthority) return true;
  return printKotsWithHub();
}
