/**
 * Client-minted ids (offline-write-brief §3.4, W2): UUIDv7 (RFC 9562) for
 * commands, orders, lines and payments. 48 bits of millisecond time keep
 * them roughly sortable; 74 random bits (WebCrypto) make a collision or a
 * guess useless (the server's primary key refuses a reuse anyway).
 */

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export function uuidv7(
  now: number = Date.now(),
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) =>
    globalThis.crypto.getRandomValues(b),
): string {
  const b = random(new Uint8Array(16));
  const ms = Math.max(0, Math.floor(now));
  // 48-bit big-endian timestamp.
  b[0] = Math.floor(ms / 2 ** 40) & 0xff;
  b[1] = Math.floor(ms / 2 ** 32) & 0xff;
  b[2] = (ms >>> 24) & 0xff;
  b[3] = (ms >>> 16) & 0xff;
  b[4] = (ms >>> 8) & 0xff;
  b[5] = ms & 0xff;
  b[6] = (b[6]! & 0x0f) | 0x70; // version 7
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const h = hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A random UUID (v4, 122 random bits, WebCrypto): the guest tracking token an
 * offline order carries (OFF-05a). No time part, unlike the ids above, so it
 * says nothing about when the bill was taken.
 */
export function uuidv4(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) =>
    globalThis.crypto.getRandomValues(b),
): string {
  const b = random(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // variant 10
  const h = hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** SHA-256 hex of a string's UTF-8 bytes (the chain hash, §3.3). */
export async function commandHash(
  text: string,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<string> {
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(new Uint8Array(digest));
}
