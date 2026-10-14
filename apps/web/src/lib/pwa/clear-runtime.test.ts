import { describe, expect, it, vi } from 'vitest';
import {
  CLEAR_RUNTIME,
  CLEAR_RUNTIME_DONE,
  RUNTIME_CACHE_PREFIX,
  cachesToDelete,
  runtimeCachesToClear,
  shellCacheName,
} from './cache-policy';
import { clearServiceWorkerRuntime } from './clear-runtime';

/** A fake controller that answers on the transferred port after `delay` ms (or never). */
function worker(delay: number | null, reply: unknown = { type: CLEAR_RUNTIME_DONE }) {
  const received: unknown[] = [];
  return {
    received,
    postMessage(message: unknown, transfer: Transferable[]) {
      received.push(message);
      const port = transfer[0] as MessagePort;
      if (delay !== null) setTimeout(() => port.postMessage(reply), delay);
    },
  };
}

describe('sign-out waits for the worker (read-layer-brief finding 7)', () => {
  it('resolves true once the worker confirms', async () => {
    const w = worker(5);
    await expect(clearServiceWorkerRuntime(w, 1000)).resolves.toBe(true);
    expect(w.received).toEqual([{ type: CLEAR_RUNTIME }]);
  });

  it('gives up after the timeout so sign-out always completes', async () => {
    vi.useFakeTimers();
    try {
      const pending = clearServiceWorkerRuntime(worker(null), 1000);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('no worker, a throwing worker or a wrong answer is false, never an error', async () => {
    await expect(clearServiceWorkerRuntime(null)).resolves.toBe(false);
    await expect(
      clearServiceWorkerRuntime({
        postMessage() {
          throw new Error('gone');
        },
      }),
    ).resolves.toBe(false);
    await expect(clearServiceWorkerRuntime(worker(1, { type: 'NOPE' }), 1000)).resolves.toBe(false);
  });
});

describe('runtime caches (CLEAR_RUNTIME)', () => {
  it('clears the image cache and never a shell cache', () => {
    const keys = [
      shellCacheName('a'),
      shellCacheName('b'),
      `${RUNTIME_CACHE_PREFIX}v1`,
      'workbox-x',
    ];
    expect(runtimeCachesToClear(keys)).toEqual(['ocopus-img-v1']);
  });

  it('a deploy never deletes the image cache', () => {
    const keys = [shellCacheName('a'), shellCacheName('b'), 'ocopus-img-v1'];
    expect(cachesToDelete(keys, shellCacheName('c'))).not.toContain('ocopus-img-v1');
  });
});
