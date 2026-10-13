#!/usr/bin/env node
/**
 * NAT-00 golden test ticket: one fixed ESC/POS byte stream that every
 * transport (LAN 9100, Bluetooth SPP, Sunmi built-in, iMin built-in) sends
 * unchanged, so a transport either delivers these exact bytes or it doesn't.
 *
 *   node golden/build-golden.mjs   ->  golden/ticket.bin, ticket.hex.txt, ticket.json
 *
 * Contents: init, a double-size header, item lines, bold total, a Devanagari
 * line twice (raw UTF-8 text, which most printers garble, and a 384-dot
 * raster via GS v 0, the brief's bitmap fallback for Indic text, §4.5), a QR
 * code (GS ( k, model 2), feed, partial cut (GS V 66 0) and a drawer kick
 * (ESC p 0 25 250, Tauri §3.10). 384 dots wide so it fits 58 mm and 80 mm.
 * The committed .bin is the reference; tools/mock-printer-9100.mjs diffs
 * received bytes against it.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ESC = 0x1b;
const GS = 0x1d;
const parts = [];
const bytes = (...b) => parts.push(Buffer.from(b));
const text = (s) => parts.push(Buffer.from(s, 'latin1'));
const utf8 = (s) => parts.push(Buffer.from(s, 'utf8'));

function readPbm(file) {
  const buf = readFileSync(file);
  // P4\n<w> <h>\n<data>
  let i = 0;
  let newlines = 0;
  while (newlines < 2) if (buf[i++] === 0x0a) newlines++;
  const [, dims] = buf.subarray(0, i).toString('ascii').trim().split('\n');
  const [w, h] = dims.split(' ').map(Number);
  return { w, h, data: buf.subarray(i) };
}

const QR_DATA = 'https://luna.invalid/nat-00/golden?v=1';
const RULE = '-'.repeat(32) + '\n';

bytes(ESC, 0x40); // ESC @ initialise
bytes(ESC, 0x74, 0x00); // ESC t 0: code page PC437
bytes(ESC, 0x61, 0x01); // centre
bytes(GS, 0x21, 0x11); // double width + height
text('LUNA SPIKE\n');
bytes(GS, 0x21, 0x00);
text('NAT-00 golden ticket v1\n');
bytes(ESC, 0x61, 0x00); // left
text(RULE);
text('Masala chai x2         Rs 80.00\n');
text('Veg sandwich x1       Rs 120.00\n');
bytes(ESC, 0x45, 0x01); // bold on
text('TOTAL                 Rs 200.00\n');
bytes(ESC, 0x45, 0x00);
text(RULE);
text('UTF-8 raw (often garbled):\n');
utf8('मसाला चाय × 2   ₹80.00\n');
text('Raster (GS v 0):\n');
const raster = readPbm(join(here, 'devanagari-raster.pbm'));
const wBytes = raster.w / 8;
bytes(GS, 0x76, 0x30, 0x00, wBytes & 0xff, wBytes >> 8, raster.h & 0xff, raster.h >> 8);
parts.push(Buffer.from(raster.data));
text('\n');
bytes(ESC, 0x61, 0x01); // centre
const qr = Buffer.from(QR_DATA, 'ascii');
bytes(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00); // model 2
bytes(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x06); // module size 6
bytes(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31); // error correction M
const storeLen = qr.length + 3;
bytes(GS, 0x28, 0x6b, storeLen & 0xff, storeLen >> 8, 0x31, 0x50, 0x30);
parts.push(qr);
bytes(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30); // print the symbol
text('\nscan me: luna nat-00\n');
bytes(ESC, 0x61, 0x00);
bytes(ESC, 0x64, 0x04); // feed 4 lines
bytes(GS, 0x56, 0x42, 0x00); // partial cut after feed
bytes(ESC, 0x70, 0x00, 0x19, 0xfa); // drawer kick, pin 2, 50 ms on / 500 ms off

const ticket = Buffer.concat(parts);
const sha256 = createHash('sha256').update(ticket).digest('hex');
writeFileSync(join(here, 'ticket.bin'), ticket);

const lines = [];
for (let off = 0; off < ticket.length; off += 16) {
  const row = ticket.subarray(off, off + 16);
  const hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ');
  const ascii = [...row].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
  lines.push(`${off.toString(16).padStart(6, '0')}  ${hex.padEnd(47)}  ${ascii}`);
}
writeFileSync(join(here, 'ticket.hex.txt'), lines.join('\n') + '\n');
writeFileSync(
  join(here, 'ticket.json'),
  JSON.stringify({ version: 1, length: ticket.length, sha256, qr: QR_DATA }, null, 2) + '\n',
);
console.log(`golden ticket: ${ticket.length} bytes, sha256 ${sha256}`);
