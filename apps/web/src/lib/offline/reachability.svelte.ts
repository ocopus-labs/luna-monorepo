import { browser } from '$app/environment';

/**
 * Can this page reach the API right now (OFF-04, offline-write-brief §12.2)?
 *
 * `navigator.onLine` alone isn't enough for a till: when the restaurant's
 * internet drops the Wi-Fi stays up, so the browser still says "online"
 * while every request fails. The API transport reports each request's
 * outcome here (a network error vs any answer from the server), and while
 * the API looks unreachable a light probe asks again every few seconds, so
 * the till notices the connection coming back without anyone tapping.
 *
 * The app builds only (the SPA); the web build has the browser's own
 * offline handling and never writes offline (W11).
 */

const PROBE_EVERY_MS = 8_000;

class Reachability {
  /** The last request reached the server (and the browser says it's online). */
  online = $state(true);
  /** Epoch ms of the last answer from the server. */
  lastOkAt = $state<number | null>(null);
  #probe: (() => Promise<boolean>) | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #listening = false;

  /** A request got an answer from the server (any status). */
  reached(): void {
    this.lastOkAt = Date.now();
    if (!this.online) this.online = browser ? navigator.onLine : true;
    if (this.online) this.#stopProbe();
  }

  /** A request failed before the server answered (network error, DNS, refused). */
  failed(): void {
    if (this.online) this.online = false;
    this.#startProbe();
  }

  /** How to ask the server if it's back (a cheap GET); set once by the shell. */
  setProbe(probe: () => Promise<boolean>): void {
    this.#probe = probe;
    if (!browser || this.#listening) return;
    this.#listening = true;
    window.addEventListener('offline', () => {
      this.online = false;
      this.#startProbe();
    });
    window.addEventListener('online', () => void this.check());
  }

  /** Ask now (the "Try again" button, the browser's `online` event). */
  async check(): Promise<boolean> {
    if (!this.#probe) return this.online;
    const ok = await this.#probe().catch(() => false);
    if (ok) this.reached();
    else this.failed();
    return ok;
  }

  #startProbe(): void {
    if (!browser || this.#timer || !this.#probe) return;
    this.#timer = setInterval(() => void this.check(), PROBE_EVERY_MS);
  }

  #stopProbe(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}

export const reachability = new Reachability();

/**
 * Wrap a `fetch` so every outcome is reported: an answer (any HTTP status)
 * means the server is reachable; a thrown error (not an abort) means it
 * isn't.
 */
export function observeReachability(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      const res = await base(input, init);
      reachability.reached();
      return res;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) reachability.failed();
      throw error;
    }
  };
}
