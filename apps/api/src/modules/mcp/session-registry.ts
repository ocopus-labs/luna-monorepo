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

  /** Remove every session belonging to one key and return them (revocation). */
  removeForKey(apiKeyId: string): T[] {
    const removed: T[] = [];
    for (const [id, entry] of this.sessions) {
      if (entry.apiKeyId === apiKeyId) {
        removed.push(entry);
        this.sessions.delete(id);
      }
    }
    return removed;
  }

  /**
   * Make room for one more session on `apiKeyId` (BE-KEY-08): while the key
   * already holds `max` or more, remove its least recently used session.
   * Returns what was removed so the caller can close each server.
   */
  evictOldestForKey(apiKeyId: string, max: number): T[] {
    const owned = [...this.sessions.entries()]
      .filter(([, e]) => e.apiKeyId === apiKeyId)
      .sort((a, b) => a[1].lastActivity - b[1].lastActivity);
    const removed: T[] = [];
    while (owned.length >= max) {
      const next = owned.shift();
      if (!next) break;
      this.sessions.delete(next[0]);
      removed.push(next[1]);
    }
    return removed;
  }

  /** Drain every session, for shutdown. */
  drain(): T[] {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    return all;
  }
}

/**
 * The grants a session's tool registrations were built from. Tools are
 * registered once, at `initialize`, so a session outliving a change to its
 * key's effective grants (minter demoted, permission revoked, feature turned
 * off) would keep the old tool set. Comparing this on every request lets the
 * service retire such a session instead (AI-02/AI-04).
 */
export function accessFingerprint(key: {
  scopes: readonly string[];
  permissions: readonly string[];
  readOnlyScopes?: readonly string[];
}): string {
  return [key.scopes, key.permissions, key.readOnlyScopes ?? []]
    .map((list) => [...list].sort().join(','))
    .join('|');
}
