/**
 * "This app build is too old" (tauri-offline-brief §3.12): set when the API
 * answers 426 to a native client, read by `ClientTooOld.svelte` in the root
 * layout. Once set it stays for the page's life: the only way out is to
 * install the update.
 */
let required = $state(false);

export const clientUpdate = {
  get required(): boolean {
    return required;
  },
};

export function markClientTooOld(): void {
  required = true;
}
