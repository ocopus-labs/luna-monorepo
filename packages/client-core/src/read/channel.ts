import type { ReadChannel, ReadNotice } from './cache';

/**
 * Multi-tab plumbing for the read cache (read-layer-brief §5.6): one
 * BroadcastChannel per user (`ocopus-rc:<userId>`) carrying notices only —
 * never data — and a Web Lock around GC, pruning and quota eviction so two
 * tabs don't evict at once. Both degrade to no-ops where the API is missing
 * (old WebViews, tests).
 */

export const READ_CHANNEL_PREFIX = 'ocopus-rc:';

function isNotice(value: unknown): value is ReadNotice {
  const t = (value as { type?: unknown } | null)?.type;
  return t === 'written' || t === 'wipe' || t === 'signout';
}

/** Opens the per-user channel, or null where BroadcastChannel doesn't exist. */
export function broadcastReadChannel(
  userId: string,
  onNotice: (notice: ReadNotice) => void,
): ReadChannel | null {
  const BC = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  if (!BC) return null;
  const channel = new BC(`${READ_CHANNEL_PREFIX}${encodeURIComponent(userId)}`);
  channel.onmessage = (event: MessageEvent) => {
    if (isNotice(event.data)) onNotice(event.data);
  };
  return {
    post(notice) {
      try {
        channel.postMessage(notice);
      } catch {
        // A closed channel: nothing to tell.
      }
    },
    close() {
      channel.close();
    },
  };
}

/** Run `fn` under an exclusive Web Lock when the browser has them, else directly. */
export function withWebLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks || typeof locks.request !== 'function') return fn();
  return locks.request(name, { mode: 'exclusive' }, () => fn()) as Promise<T>;
}
