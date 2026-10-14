import { CLEAR_RUNTIME, CLEAR_RUNTIME_DONE } from './cache-policy';

/** How long sign-out waits for the worker before navigating anyway. */
export const CLEAR_RUNTIME_TIMEOUT_MS = 1000;

interface WorkerLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
}

/**
 * Ask the service worker to drop its runtime caches and wait for its answer
 * on a `MessageChannel`, at most `timeoutMs` (read-layer-brief §7.3, finding
 * 7). Sign-out used to post and navigate at once, so once the worker holds
 * image caches the message could be lost with the page. Resolves `true` when
 * the worker confirmed, `false` on no worker, an error or the timeout; never
 * throws, so sign-out always completes.
 */
export function clearServiceWorkerRuntime(
  controller: WorkerLike | null | undefined = typeof navigator === 'undefined'
    ? null
    : navigator.serviceWorker?.controller,
  timeoutMs: number = CLEAR_RUNTIME_TIMEOUT_MS,
): Promise<boolean> {
  if (!controller || typeof MessageChannel === 'undefined') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.port1.close();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      finish((event.data as { type?: unknown } | null)?.type === CLEAR_RUNTIME_DONE);
    };
    try {
      controller.postMessage({ type: CLEAR_RUNTIME }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}
