/**
 * Ownership-checked store for live MCP sessions.
 *
 * Split out of `McpService` for two reasons. The first is testability: that
 * class injects 37 feature services, and importing it transitively pulls in
 * ESM-only packages that the CommonJS Jest transform cannot load, so nothing
 * inside it can be unit-tested. The same constraint produced
 * `tool-router.core.ts`. The second is that this is the security boundary —
 * whether one tenant may touch another's session — and that deserves to be
 * readable in one screen rather than spread across three request handlers.
 *
 * Deliberately free of imports so it stays loadable anywhere.
 */

/** Structural shape of what a session holds — all this module needs to know. */
export interface McpSessionEntry {
  transport: { handleRequest: (...args: never[]) => unknown };
  server: { close: () => Promise<void> };
  lastActivity: number;
  apiKeyId: string;
}

export class McpSessionRegistry<T extends McpSessionEntry = McpSessionEntry> {
  private readonly sessions = new Map<string, T>();

  get size(): number {
    return this.sessions.size;
  }

  add(sessionId: string, entry: T): void {
    this.sessions.set(sessionId, entry);
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /**
   * The session this caller is allowed to act on, or null.
   *
   * A session belonging to a different key is reported the same way as one that
   * does not exist. Session ids are unguessable but not secret — they ride in a
   * request header — so distinguishing the two cases would turn this into an
   * oracle for which ids are live.
   */
  resolveOwned(sessionId: string | undefined, apiKeyId: string): T | null {
    if (!sessionId) return null;
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.apiKeyId !== apiKeyId) return null;
    return entry;
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  touch(entry: T, now = Date.now()): void {
    entry.lastActivity = now;
  }

  /**
   * Remove sessions idle beyond `timeoutMs` and return them, so the caller can
   * close each server without this module needing to know how.
   */
  reap(timeoutMs: number, now = Date.now()): { id: string; entry: T }[] {
    const expired: { id: string; entry: T }[] = [];
    for (const [id, entry] of this.sessions) {
      if (now - entry.lastActivity > timeoutMs) {
        expired.push({ id, entry });
        this.sessions.delete(id);
      }
    }
    return expired;
  }

  /** Drain every session, for shutdown. */
  drain(): T[] {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    return all;
  }
}
