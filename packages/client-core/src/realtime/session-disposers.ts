/**
 * Per-session resources that must go on sign-out or an identity switch
 * (FND-FR-57, AI-FR-29): the orders and waitlist sockets and the assistant's
 * store. Each heavy module (socket.io, the AI SDK) registers its disposer the
 * first time it creates something, so the sign-out path can close them
 * without importing those modules (perf plan §2.6.1: they stay out of the
 * JS loaded before first render). Nothing created means nothing to close.
 */
const disposers = new Map<string, () => void>();

export function registerSessionDisposer(key: string, dispose: () => void): void {
  disposers.set(key, dispose);
}

/** Close every per-session resource that was created in this tab. */
export function disposeSessionResources(): void {
  for (const dispose of disposers.values()) dispose();
}
