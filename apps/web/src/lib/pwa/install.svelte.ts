import { m } from '@ocopus/i18n/messages';
import { STORAGE_KEYS, browserStorage, readStored, writeStored } from '@ocopus/client-core';
import { toast } from '@ocopus/ui';
import { pwa } from './pwa.svelte';
import { installAction, installInstructions, type InstallAction } from './platform';

export { HINT_AFTER_SESSIONS, hintEligible } from './platform';

/**
 * Install entry points (pwa-brief §5.1, D-A6, PWA-10): the UserMenu item,
 * Account › Notifications "This device", and the one-time hint. All three
 * call `startInstall()`. Never an auto-popping modal; the iOS sheet opens
 * only from a tap.
 */

class InstallSheet {
  open = $state(false);
}
/** The one iOS "Add to Home Screen" sheet, hosted by `PwaRoot`. */
export const iosSheet = new InstallSheet();

/** What the install entry does here, or `null` to hide it (installed, unsupported). */
export function currentInstallAction(): InstallAction | null {
  return installAction({
    platform: pwa.platform,
    installed: pwa.installed,
    promptable: pwa.installable,
  });
}

export async function startInstall(): Promise<void> {
  const action = currentInstallAction();
  if (action === 'ios-sheet') {
    iosSheet.open = true;
    return;
  }
  if (action === 'instructions') {
    toast.info(m.pwa_install_title(), { description: installInstructions(pwa.platform) });
    return;
  }
  if (action !== 'prompt') return;
  try {
    const outcome = await pwa.promptInstall();
    if (outcome === 'accepted') {
      toast.success(m.pwa_installed(), { description: m.pwa_installed_body() });
    }
  } catch {
    toast.error(m.pwa_install_prompt_failed(), {
      description: m.pwa_install_prompt_failed_body(),
    });
  }
}

// ── The one-time hint (§5.1) ───────────────────────────────────────────

/**
 * Count this tab as one staff session (once per tab, device keys). Called
 * by the staff shell on mount.
 */
export function countStaffSession(): number {
  const areas = browserStorage();
  const counted = readStored<boolean>(areas, STORAGE_KEYS.staffSessionCounted);
  const count = readStored<number>(areas, STORAGE_KEYS.staffSessions) ?? 0;
  if (counted) return count;
  writeStored(areas, STORAGE_KEYS.staffSessionCounted, true);
  writeStored(areas, STORAGE_KEYS.staffSessions, count + 1);
  return count + 1;
}

export function hintDismissed(): boolean {
  return readStored<number>(browserStorage(), STORAGE_KEYS.installHintDismissedAt) !== null;
}

export function dismissHint(): void {
  writeStored(browserStorage(), STORAGE_KEYS.installHintDismissedAt, Date.now());
}
