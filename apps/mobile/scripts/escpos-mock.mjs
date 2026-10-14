#!/usr/bin/env node
/**
 * A stand-in LAN receipt printer for NAT-05 testing: listens on TCP (default
 * 127.0.0.1:9100), saves every job's raw bytes, prints a readable summary,
 * and answers the real-time status queries (`DLE EOT n`) like a healthy
 * printer. The Android emulator reaches it as 10.0.2.2:<port>.
 *
 *   node apps/mobile/scripts/escpos-mock.mjs [--port=9100] [--out=<dir>] [--paper-out]
 *
 * Jobs land in <dir> (default: the OS temp dir /escpos-mock) as
 * <time>-<n>.bin. Nothing here is a real printer driver; it's for checking
 * what the app sent.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }),
);
const port = Number(args.port ?? 9100);
const out = String(args.out ?? join(tmpdir(), 'escpos-mock'));
const paperOut = args['paper-out'] === true;
mkdirSync(out, { recursive: true });

/** CP437 upper half for the box-drawing rules the layouts use. */
const CP437 = { 0xc4: '─', 0xcd: '═', 0xb3: '│' };

export function summarize(buf) {
  const text = [];
  const notes = new Set();
  let line = '';
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0x1b) {
      const c = buf[i + 1];
      if (c === 0x40) notes.add('init');
      else if (c === 0x70) {
        notes.add(`drawer kick (pin ${buf[i + 2]}, ${buf[i + 3] * 2} ms)`);
        i += 4;
        continue;
      }
      // ESC x n: skip one parameter byte for the common two-byte commands.
      i += c === 0x40 ? 1 : 2;
      continue;
    }
    if (b === 0x1d) {
      const c = buf[i + 1];
      if (c === 0x56) {
        notes.add('cut');
        i += buf[i + 2] === 0x41 || buf[i + 2] === 0x42 ? 3 : 2;
        continue;
      }
      if (c === 0x76 && buf[i + 2] === 0x30) {
        const w = buf[i + 4] | (buf[i + 5] << 8);
        const h = buf[i + 6] | (buf[i + 7] << 8);
        notes.add('raster image');
        text.push(`[bitmap ${w * 8}x${h} dots]`);
        i += 7 + w * h;
        continue;
      }
      i += 2;
      continue;
    }
    if (b === 0x1c) {
      i += 1;
      continue;
    }
    if (b === 0x0a) {
      text.push(line);
      line = '';
      continue;
    }
    if (b === 0x0d) continue;
    if (b >= 0x20 && b < 0x7f) line += String.fromCharCode(b);
    else if (CP437[b]) line += CP437[b];
    else if (b >= 0x80) line += '·';
  }
  if (line) text.push(line);
  return { text, notes: [...notes] };
}

let n = 0;
const server = createServer((socket) => {
  const id = ++n;
  const chunks = [];
  const started = Date.now();
  const from = socket.remoteAddress;
  socket.on('data', (data) => {
    chunks.push(data);
    // Real-time status: DLE EOT 2 (offline cause) / DLE EOT 4 (paper).
    for (let i = 0; i + 2 < data.length; i++) {
      if (data[i] === 0x10 && data[i + 1] === 0x04) {
        const q = data[i + 2];
        socket.write(Buffer.from([q === 4 && paperOut ? 0x72 : 0x12]));
      }
    }
  });
  socket.on('end', () => socket.end());
  socket.on('close', () => {
    const buf = Buffer.concat(chunks);
    if (buf.length === 0) return;
    const statusOnly =
      buf.length % 3 === 0 &&
      buf.every((b, i) => (i % 3 === 0 ? b === 0x10 : i % 3 === 1 ? b === 0x04 : true));
    const file = join(out, `${new Date().toISOString().replace(/[:.]/g, '-')}-${id}.bin`);
    writeFileSync(file, buf);
    const { text, notes } = summarize(buf);
    console.log(
      `\n── job ${id}: ${buf.length} bytes in ${Date.now() - started} ms from ${from} ${statusOnly ? '(status query)' : ''}`,
    );
    console.log(`   ${notes.join(', ') || 'no commands'} -> ${file}`);
    for (const l of text) console.log(`   | ${l}`);
  });
  socket.on('error', () => {});
});

server.listen(port, '127.0.0.1', () => {
  console.log(
    `ESC/POS mock printer on 127.0.0.1:${port} (emulator: 10.0.2.2:${port}); jobs -> ${out}`,
  );
});
