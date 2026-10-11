/**
 * Which install path this browser has (pwa-brief §2.1, §5.1). Pure, from the
 * user agent and a few capability flags, so the matrix is unit-tested.
 */
export type InstallPlatform =
  /** iPhone/iPad Safari: Share › Add to Home Screen (our sheet). */
  | 'ios-safari'
  /** Another browser on iOS: the sheet, with "open this page in Safari first". */
  | 'ios-other'
  /** Android Chromium browsers (Chrome, Edge, Samsung): `beforeinstallprompt`. */
  | 'android'
  /** Desktop Chrome/Edge: `beforeinstallprompt`. */
  | 'desktop-chromium'
  /** Firefox (Windows taskbar tabs, Android menu): instructions only. */
  | 'firefox'
  /** macOS Safari 17+: File › Add to Dock. */
  | 'safari-mac'
  | 'unknown';

export interface PlatformSignals {
  readonly userAgent: string;
  /** `navigator.maxTouchPoints`: iPadOS reports a Mac user agent. */
  readonly maxTouchPoints?: number;
}

export function detectPlatform({
  userAgent: ua,
  maxTouchPoints = 0,
}: PlatformSignals): InstallPlatform {
  const iPadAsMac = /Macintosh/.test(ua) && maxTouchPoints > 1;
  const ios = /iPhone|iPad|iPod/.test(ua) || iPadAsMac;
  if (ios) {
    // Chrome, Firefox, Edge and others on iOS mark themselves.
    return /CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|DuckDuckGo|YaBrowser/.test(ua)
      ? 'ios-other'
      : 'ios-safari';
  }
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Android/.test(ua)) return /Chrome\/|SamsungBrowser\//.test(ua) ? 'android' : 'unknown';
  if (/Chrome\/|Edg\//.test(ua)) return 'desktop-chromium';
  if (/Macintosh/.test(ua) && /Version\/\d+.*Safari\//.test(ua)) return 'safari-mac';
  return 'unknown';
}

/** What the "Install app" entry does on this platform, or `null` to hide it. */
export type InstallAction =
  /** Call the deferred `beforeinstallprompt`. */
  | 'prompt'
  /** Open the iOS Add to Home Screen sheet. */
  | 'ios-sheet'
  /** One line of instructions in a popover. */
  | 'instructions';

export function installAction(opts: {
  platform: InstallPlatform;
  installed: boolean;
  /** A deferred `beforeinstallprompt` is held. */
  promptable: boolean;
}): InstallAction | null {
  if (opts.installed) return null;
  if (opts.promptable) return 'prompt';
  if (opts.platform === 'ios-safari' || opts.platform === 'ios-other') return 'ios-sheet';
  if (opts.platform === 'firefox' || opts.platform === 'safari-mac') return 'instructions';
  return null;
}

/** The one line of instructions for browsers without a prompt (§5.1). */
export function installInstructions(platform: InstallPlatform): string {
  return platform === 'safari-mac'
    ? 'In Safari, choose File › Add to Dock.'
    : 'Use the app button in the address bar, or Install from the browser menu.';
}

/** The install hint shows from the third staff session on this device (§5.1). */
export const HINT_AFTER_SESSIONS = 3;

/** The hint's rule: 3+ sessions, not dismissed, not installed, and a real install path. */
export function hintEligible(opts: {
  sessions: number;
  dismissed: boolean;
  action: InstallAction | null;
}): boolean {
  return (
    opts.sessions >= HINT_AFTER_SESSIONS &&
    !opts.dismissed &&
    (opts.action === 'prompt' || opts.action === 'ios-sheet')
  );
}
