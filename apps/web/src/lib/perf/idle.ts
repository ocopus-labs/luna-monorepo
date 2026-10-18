/**
 * Background work that must not compete with the screen the person is
 * looking at (perf PR 4): wait for an idle moment, and for the screen's own
 * requests to finish first.
 */

/** Resolves at the next idle moment (or after 50 ms where there is no `requestIdleCallback`). */
export function idle(timeoutMs = 1_500): Promise<void> {
  return new Promise<void>((resolve) => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: unknown) => number })
      .requestIdleCallback;
    if (ric) ric(() => resolve(), { timeout: timeoutMs });
    else setTimeout(resolve, 50);
  });
}

/** Resolves once no query is fetching (or after `capMs`), then at idle. */
export async function whenQuiet(
  queryClient: { isFetching: () => number },
  capMs = 15_000,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  const deadline = Date.now() + capMs;
  while (queryClient.isFetching() > 0 && Date.now() < deadline) await sleep(250);
  await idle();
}
