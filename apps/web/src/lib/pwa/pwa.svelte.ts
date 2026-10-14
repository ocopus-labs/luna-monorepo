import { dev } from '$app/environment';
import { IS_SPA } from '$lib/platform';
import { env } from '$env/dynamic/public';
import { detectPlatform, type InstallPlatform } from './platform';
import { workerScriptUrl } from './cache-policy';
import { publicEnv } from '$lib/env';

/**
 * The staff app's service worker and install state (pwa-brief §4.5, PWA-05).
 * One store per tab. `start()` runs from the staff shell only
 * (`(protected)/+layout.svelte`, via `PwaRoot`), so guests on the store, QR,
 * public and display pages never get a worker from us.
 *
 * Registration happens only in production builds, in a secure context (a TV
 * on `http://<LAN-ip>` gets none, and that's fine). `PUBLIC_PWA_DEV=1`
 * forces it in `vite dev` for debugging (a module worker, Chromium only).
 */

export type PwaState = 'unsupported' | 'registering' | 'active' | 'update-ready' | 'error';

/** Chromium's install prompt event (not in the DOM lib). */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const UPDATE_EVERY_MS = 30 * 60_000;

class Pwa {
  state = $state<PwaState>('unsupported');
  /** The installed, waiting new version (`update-ready`). */
  waiting = $state.raw<ServiceWorker | null>(null);
  /** The deferred `beforeinstallprompt`, while the browser offers install. */
  installEvent = $state.raw<BeforeInstallPromptEvent | null>(null);
  /** Running as the installed app (standalone display mode, or iOS Home Screen). */
  installed = $state(false);
  platform = $state<InstallPlatform>('unknown');
  /** A new version took over because another tab applied it (not this one). */
  updatedElsewhere = $state(false);

  #started = false;
  #registration: ServiceWorkerRegistration | null = null;
  /** Set when this tab asked for the switch: its `controllerchange` reloads once. */
  #applying = false;
  #reloaded = false;
  #lastCheck = 0;

  get installable(): boolean {
    return this.installEvent !== null;
  }

  /** Idempotent; call from the staff shell on mount. */
  start(): void {
    if (this.#started || typeof window === 'undefined') return;
    this.#started = true;
    this.platform = detectPlatform({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
    });
    const standalone = window.matchMedia?.('(display-mode: standalone)');
    const sync = () =>
      (this.installed =
        !!standalone?.matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true);
    sync();
    standalone?.addEventListener?.('change', sync);
    window.addEventListener('beforeinstallprompt', (event) => {
      // Ours to show from the menu or the hint; never the browser's mini-bar.
      event.preventDefault();
      this.installEvent = event as BeforeInstallPromptEvent;
    });
    window.addEventListener('appinstalled', () => {
      this.installEvent = null;
      this.installed = true;
    });
    void this.#register();
  }

  async #register(): Promise<void> {
    const forced = dev && env.PUBLIC_PWA_DEV === '1';
    // The SPA build ships no service worker: the native shells bundle the app
    // and update with it (tauri-offline-brief §3.12).
    if (IS_SPA) return;
    if ((dev && !forced) || !('serviceWorker' in navigator) || !window.isSecureContext) return;
    this.state = 'registering';
    const container = navigator.serviceWorker;
    let hadController = !!container.controller;
    container.addEventListener('controllerchange', () => {
      if (this.#applying) {
        this.#reload();
        return;
      }
      // The first install claims the page: nothing changed for the user.
      if (hadController) {
        this.updatedElsewhere = true;
        this.waiting = null;
        if (this.state === 'update-ready') this.state = 'active';
      }
      hadController = true;
    });
    try {
      // The image cache needs our cloud's name (read-layer-brief §7.3); the
      // worker has no runtime env, so it rides on the script URL.
      const script = workerScriptUrl(publicEnv().PUBLIC_CLOUDINARY_CLOUD_NAME);
      const registration = await container.register(script, {
        scope: '/',
        updateViaCache: 'none',
        type: forced ? 'module' : 'classic',
      });
      this.#registration = registration;
      this.state = 'active';
      this.#lastCheck = Date.now();
      if (registration.waiting && container.controller) this.#ready(registration.waiting);
      registration.addEventListener('updatefound', () => {
        const next = registration.installing;
        next?.addEventListener('statechange', () => {
          // `installed` with a controller = a new version waiting behind it.
          if (next.state === 'installed' && container.controller) this.#ready(next);
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void this.checkForUpdate();
      });
    } catch {
      this.state = 'error';
    }
  }

  #ready(worker: ServiceWorker): void {
    this.waiting = worker;
    this.state = 'update-ready';
  }

  /** Ask the server for a new worker, at most every 30 min unless forced. */
  async checkForUpdate(force = false): Promise<void> {
    const registration = this.#registration;
    if (!registration) return;
    if (!force && Date.now() - this.#lastCheck < UPDATE_EVERY_MS) return;
    this.#lastCheck = Date.now();
    await registration.update().catch(() => undefined);
  }

  /**
   * Switch to the waiting version: the worker takes over and this tab
   * reloads once. Only ever called from a tap (or a kiosk's reload moment).
   * `fallbackMs` reloads anyway if the switch doesn't happen in time.
   */
  applyUpdate(options: { fallbackMs?: number } = {}): void {
    const waiting = this.waiting ?? this.#registration?.waiting ?? null;
    if (!waiting) {
      this.#reload();
      return;
    }
    this.#applying = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    if (options.fallbackMs) setTimeout(() => this.#reload(), options.fallbackMs);
  }

  #reload(): void {
    if (this.#reloaded) return;
    this.#reloaded = true;
    location.reload();
  }

  /** Show the browser's install prompt; `unavailable` if there's none held. */
  async promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    const event = this.installEvent;
    if (!event) return 'unavailable';
    await event.prompt();
    const { outcome } = await event.userChoice;
    // A prompt event can be used once.
    this.installEvent = null;
    return outcome;
  }
}

export const pwa = new Pwa();
