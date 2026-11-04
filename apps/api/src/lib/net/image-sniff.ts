/**
 * The image family of a file's leading bytes (RX-16): what the bytes are,
 * whatever the server's `Content-Type` claims.
 */

export const FETCHABLE_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;
export type FetchableImageType = (typeof FETCHABLE_IMAGE_TYPES)[number];

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const ascii = (b: Buffer, from: number, to: number) =>
  b.toString('ascii', from, to);

const isJpeg = (b: Buffer) =>
  b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

const isPng = (b: Buffer) =>
  b.length >= 8 && b.subarray(0, 8).equals(PNG_SIGNATURE);

const isWebp = (b: Buffer) =>
  b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP';

const isAvif = (b: Buffer) =>
  b.length >= 12 &&
  ascii(b, 4, 8) === 'ftyp' &&
  /^avi[fs]$/.test(ascii(b, 8, 12));

const SIGNATURES: ReadonlyArray<
  readonly [FetchableImageType, (b: Buffer) => boolean]
> = [
  ['image/jpeg', isJpeg],
  ['image/png', isPng],
  ['image/webp', isWebp],
  ['image/avif', isAvif],
];

/** The image family of the leading bytes, or null. */
export function sniffFetchedImage(b: Buffer): FetchableImageType | null {
  return SIGNATURES.find(([, test]) => test(b))?.[0] ?? null;
}
