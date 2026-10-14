/**
 * One available desktop update, in the Tauri updater's dynamic-server format
 * (BE-TAURI-05). Field names are Tauri's, hence `pub_date`.
 */
export class DesktopUpdateDto {
  /** The new version, e.g. `0.2.0`. */
  version: string;
  /** Release notes shown before installing. */
  notes: string;
  /** RFC 3339 release time, or null. */
  pub_date: string | null;
  /** https URL of the installer (NSIS `.exe`). */
  url: string;
  /** The `.sig` contents: Ed25519 (minisign) over the installer, checked by the app. */
  signature: string;
}
