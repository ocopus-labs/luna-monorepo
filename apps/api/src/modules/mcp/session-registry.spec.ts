import { McpSessionRegistry, type McpSessionEntry } from './session-registry';

/**
 * Cross-tenant access to a live MCP session.
 *
 * The POST path always verified that a reused session belonged to the calling
 * key. GET and DELETE checked only that the session existed, so any holder of
 * any valid key — including one issued for a different business — could attach
 * to another tenant's event stream or close it. Session ids are unguessable but
 * not secret: they ride in a request header, and used to be written to the
 * application log on every session creation.
 */
describe('McpSessionRegistry ownership', () => {
  const OWNER = 'key-owner';
  const OTHER = 'key-other';
  const SID = 'session-abc';

  let registry: McpSessionRegistry;

  const entryFor = (apiKeyId: string, lastActivity = Date.now()) =>
    ({
      transport: { handleRequest: jest.fn() },
      server: { close: jest.fn().mockResolvedValue(undefined) },
      lastActivity,
      apiKeyId,
    }) as unknown as McpSessionEntry;

  beforeEach(() => {
    registry = new McpSessionRegistry();
    registry.add(SID, entryFor(OWNER));
  });

  it('resolves a session for the key that owns it', () => {
    expect(registry.resolveOwned(SID, OWNER)).not.toBeNull();
  });

  it('refuses a foreign key holding a valid session id', () => {
    expect(registry.resolveOwned(SID, OTHER)).toBeNull();
  });

  it('answers identically for a foreign session and a missing one', () => {
    // Same result either way, so the caller cannot use this as an oracle for
    // which session ids are live.
    expect(registry.resolveOwned(SID, OTHER)).toBe(
      registry.resolveOwned('no-such-session', OTHER),
    );
  });

  it('returns null when no session id was supplied', () => {
    expect(registry.resolveOwned(undefined, OWNER)).toBeNull();
  });

  it('leaves a foreign session in place after a refused lookup', () => {
    registry.resolveOwned(SID, OTHER);
    expect(registry.has(SID)).toBe(true);
    expect(registry.resolveOwned(SID, OWNER)).not.toBeNull();
  });

  describe('reap', () => {
    const TIMEOUT = 1000;

    it('removes and returns sessions idle past the timeout', () => {
      const now = 10_000;
      registry.add('stale', entryFor(OTHER, now - TIMEOUT - 1));

      const reaped = registry.reap(TIMEOUT, now);

      expect(reaped.map((r) => r.id)).toEqual(['stale']);
      expect(registry.has('stale')).toBe(false);
    });

    it('keeps sessions still inside the window', () => {
      const now = 10_000;
      registry.add('fresh', entryFor(OTHER, now - 1));

      expect(registry.reap(TIMEOUT, now).map((r) => r.id)).not.toContain(
        'fresh',
      );
      expect(registry.has('fresh')).toBe(true);
    });

    it('hands back the entry so the caller can close its server', () => {
      const now = 10_000;
      registry.add('stale', entryFor(OTHER, now - TIMEOUT - 1));

      const [{ entry }] = registry.reap(TIMEOUT, now);
      expect(entry.server.close).toBeDefined();
    });
  });

  it('drains everything for shutdown', () => {
    registry.add('second', entryFor(OTHER));
    expect(registry.drain()).toHaveLength(2);
    expect(registry.size).toBe(0);
  });

  it('touch extends the idle window', () => {
    const now = 10_000;
    const entry = registry.resolveOwned(SID, OWNER);
    registry.touch(entry, now);

    expect(registry.reap(1000, now + 500)).toHaveLength(0);
    expect(registry.reap(1000, now + 2000)).toHaveLength(1);
  });

  it('keeps at most five sessions per key, closing the least recently used (BE-KEY-08)', () => {
    const fresh = new McpSessionRegistry();
    for (let i = 0; i < 5; i++) fresh.add(`s${i}`, entryFor(OWNER, 1000 + i));
    fresh.add('other', entryFor(OTHER, 1));

    const evicted = fresh.evictOldestForKey(OWNER, 5);

    expect(evicted).toHaveLength(1);
    expect(evicted[0].lastActivity).toBe(1000);
    expect(fresh.has('s0')).toBe(false);
    expect(fresh.has('other')).toBe(true);
    expect(fresh.evictOldestForKey(OWNER, 5)).toHaveLength(0);
  });
});
