import { toLanguageTag, toLunaLocale } from '@ocopus/i18n';
import { updateDisplayPreferences, type PolicyClient } from '@ocopus/client-core';
import { i18n } from './locale.svelte';

/**
 * After the staff session loads (protected layout): the account's saved
 * language becomes the person's language on this device. A language picked
 * on the sign-in screen wins once and is saved to the account, so it follows
 * the person to their other devices. Offline (no profile) keeps the device's
 * copy.
 */
export async function syncAccountLocale(
  saved: string | null | undefined,
  client: () => PolicyClient,
): Promise<void> {
  const pending = i18n.takePendingChoice();
  if (pending) {
    i18n.setUserLocale(toLanguageTag(pending));
    if (toLunaLocale(saved) === pending) return;
    try {
      await updateDisplayPreferences(client(), { language: toLanguageTag(pending) });
    } catch {
      // Still applied here; the account keeps its old value until the next
      // change in Account settings.
    }
    return;
  }
  if (saved) i18n.setUserLocale(saved);
}
