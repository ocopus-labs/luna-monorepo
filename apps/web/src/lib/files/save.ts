import { downloadFileName, detectRuntime, toPresentedError } from '@ocopus/client-core';
import { toApiError } from '@ocopus/contract';
import { m } from '@ocopus/i18n/messages';
import { toast } from '@ocopus/ui';
import { IS_SPA } from '$lib/platform';
import { apiFetch, browserApiBase, usesBearer } from '$lib/session/transport';

/**
 * Files the app hands to the user: exports, reports, backup codes.
 *
 * One rule for every download, chosen for the native apps (tauri-offline-
 * brief §3.3; the SPA has no cookie, so an export link opened directly would
 * be a signed-out request):
 *
 * - **API files** (CSV exports, report downloads): on the web, the browser
 *   follows the cookie-authenticated link as before. With the device-bound
 *   bearer session, the app fetches the file through the bearer transport
 *   (signed, `Authorization: Bearer`, no cookie) and saves the bytes. No
 *   signed download URLs: a URL that authorises a download is a credential in
 *   a URL (history, logs, the share sheet), and each export endpoint would
 *   need a token mint; fetching through the transport reuses the session,
 *   the guards and the tenant checks every endpoint already has.
 * - **Saving bytes**: the browser's `<a download>` on the web and in a plain
 *   browser; in the Android app the WebView can't save a `blob:` link, so the
 *   bytes go to the device plugin (Downloads on Android 10+, the share sheet
 *   below). The desktop app (TAURI-04) asks where with Windows' save dialog
 *   (its own Rust command; no file-system access is granted to the page).
 */

function inAndroidApp(): boolean {
  return IS_SPA && detectRuntime() === 'capacitor-android';
}

function inDesktopApp(): boolean {
  return IS_SPA && detectRuntime() === 'tauri';
}

function anchorDownload(href: string, filename: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
}

/** Save `blob` as `filename` (the browser's download, or the app's Downloads). */
export async function saveFile(blob: Blob, filename: string): Promise<void> {
  if (inAndroidApp()) {
    const native = await import('$lib/native/capacitor');
    const saved = await native.saveNativeFile(blob, filename);
    if (saved.location === 'downloads')
      toast.success(m.common_saved_to_downloads({ file: saved.filename }));
    return;
  }
  if (inDesktopApp()) {
    // WebView2 would save a blob: link silently to Downloads; the desktop
    // app asks where, through its own save dialog (TAURI-04).
    const native = await import('$lib/native/tauri');
    const saved = await native.saveNativeFile(blob, filename);
    if (saved.saved) toast.success(m.common_saved_file({ file: saved.filename ?? filename }));
    return;
  }
  const url = URL.createObjectURL(blob);
  anchorDownload(url, filename);
  // Let the click start the download before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Text to a file (backup codes, a chat transcript, a table-links CSV). */
export function saveText(text: string, filename: string, type = 'text/plain'): Promise<void> {
  return saveFile(new Blob([text], { type }), filename);
}

/** Whether `href` points at the API origin the app authenticates against. */
export function isApiHref(href: string, pageOrigin: string = location.origin): boolean {
  const base = browserApiBase();
  try {
    const target = new URL(href, pageOrigin);
    const api = new URL(base || pageOrigin, pageOrigin);
    return target.origin === api.origin;
  } catch {
    return false;
  }
}

/**
 * Download an API file (an export link). The web follows the link with its
 * cookie, unchanged; the bearer session fetches and saves it.
 */
export async function downloadApiFile(href: string, fallbackName = 'download'): Promise<void> {
  if (!usesBearer()) {
    anchorDownload(href, '');
    return;
  }
  const doFetch = apiFetch()!;
  const response = await doFetch(new URL(href, location.origin).toString(), {
    method: 'GET',
    cache: 'no-store',
  });
  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      /* not JSON */
    }
    throw toApiError(response, body);
  }
  const name = downloadFileName(response.headers.get('content-disposition'), fallbackName);
  await saveFile(await response.blob(), name);
}

/** {@link downloadApiFile} with the failure shown as a toast. */
export async function downloadApiFileOrToast(href: string, fallbackName?: string): Promise<void> {
  try {
    await downloadApiFile(href, fallbackName);
  } catch (error) {
    toast.error(toPresentedError(error).message);
  }
}

/**
 * Bearer mode only: every `<a href="<api>/…" download>` on the page (the
 * export buttons) is fetched and saved through {@link downloadApiFile}
 * instead of being followed. One listener instead of rewriting each export
 * button; the web build never installs it. Returns the uninstaller.
 */
export function installApiDownloads(): () => void {
  if (!usesBearer()) return () => {};
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest('a[href][download]');
    if (!(link instanceof HTMLAnchorElement)) return;
    const href = link.getAttribute('href') ?? '';
    if (!href || href.startsWith('blob:') || href.startsWith('data:') || !isApiHref(href)) return;
    event.preventDefault();
    const name = link.getAttribute('download') || undefined;
    void downloadApiFileOrToast(link.href, name);
  };
  document.addEventListener('click', onClick, true);
  return () => document.removeEventListener('click', onClick, true);
}
