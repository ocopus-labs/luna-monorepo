import {
  decodeMessageCursor,
  decodeSessionCursor,
  encodeMessageCursor,
  encodeSessionCursor,
} from './agent-cursor';

const AT = new Date('2026-07-28T09:00:00.000Z');

describe('session cursors', () => {
  it('round-trips every ordering value', () => {
    for (const pinned of [true, false]) {
      const cursor = encodeSessionCursor({
        pinned,
        lastMessageAt: AT,
        id: 's-1',
      });
      expect(decodeSessionCursor(cursor)).toEqual({
        pinned,
        lastMessageAt: AT,
        id: 's-1',
      });
    }
  });

  // The contract calls the cursor opaque and says to pass it back verbatim, so
  // it must survive a query string without escaping.
  it('is URL-safe', () => {
    const cursor = encodeSessionCursor({
      pinned: true,
      lastMessageAt: AT,
      id: 'a/b+c=d',
    });
    expect(cursor).toBe(encodeURIComponent(cursor));
    expect(decodeSessionCursor(cursor)?.id).toBe('a/b+c=d');
  });

  it('rejects anything it did not mint', () => {
    for (const raw of [
      '',
      'not-base64!!',
      // A bare uuid — what the previous implementation used as a cursor.
      '9f8b7c6d-1234-4321-abcd-000000000000',
      Buffer.from('v2 1 2026-07-28T09:00:00.000Z s-1').toString('base64url'),
      Buffer.from('v1 1 s-1').toString('base64url'),
      Buffer.from('v1 2 2026-07-28T09:00:00.000Z s-1').toString('base64url'),
      Buffer.from('v1 1 not-a-date s-1').toString('base64url'),
      Buffer.from('v1 1 2026-07-28T09:00:00.000Z ').toString('base64url'),
    ]) {
      expect(decodeSessionCursor(raw)).toBeNull();
    }
  });
});

describe('message cursors', () => {
  it('round-trips a seq', () => {
    for (const seq of [0, 1, 42, 999_999]) {
      expect(decodeMessageCursor(encodeMessageCursor(seq))).toBe(seq);
    }
  });

  it('rejects anything it did not mint', () => {
    for (const raw of [
      '',
      'm-2',
      Buffer.from('v1 abc').toString('base64url'),
      Buffer.from('v1 1.5').toString('base64url'),
      Buffer.from('v2 7').toString('base64url'),
      // Two fields where one is expected — a session cursor, reused by mistake.
      encodeSessionCursor({ pinned: false, lastMessageAt: AT, id: 's-1' }),
    ]) {
      expect(decodeMessageCursor(raw)).toBeNull();
    }
  });
});
