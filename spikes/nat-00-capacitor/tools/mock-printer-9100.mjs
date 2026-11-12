#!/usr/bin/env node
/**
 * A fake LAN receipt printer: listens on TCP 9100 (or PORT), stores every job
 * it receives and diffs the bytes against golden/ticket.bin.
 *
 *   node tools/mock-printer-9100.mjs [--port 9100] [--out results/mock-printer]
 *
 * A job ends when the client closes the socket, or after 1.5 s of silence
 * (some apps keep the socket open). Each job is written to
 * <out>/job-<n>-<timestamp>.bin and reported as MATCH or DIFF (first differing
 * offset, lengths). From the Android emulator the host is 10.0.2.2; from a
 * phone on the same Wi-Fi it's this PC's LAN IP (allow the port in the
 * Windows firewall).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const port = Number(arg('port', process.env.PORT ?? 9100));
const out = resolve(arg('out', join(root, 'results', 'mock-printer')));
const golden = readFileSync(join(root, 'golden', 'ticket.bin'));
const sha = (b) => createHash('sha256').update(b).digest('hex');
mkdirSync(out, { recursive: true });

let jobs = 0;
function finish(chunks, peer, startedAt) {
  const data = Buffer.concat(chunks);
  if (data.length === 0) return;
  const n = ++jobs;
  const file = join(out, `job-${n}-${new Date().toISOString().replace(/[:.]/g, '-')}.bin`);
  writeFileSync(file, data);
  let verdict = 'MATCH';
  let detail = '';
  if (!data.equals(golden)) {
    verdict = 'DIFF';
    let i = 0;
    while (i < data.length && i < golden.length && data[i] === golden[i]) i++;
    detail = ` first difference at offset ${i} (0x${i.toString(16)}); got ${data.length} bytes, golden ${golden.length}`;
  }
  const ms = Date.now() - startedAt;
  const line = `[job ${n}] ${verdict} ${data.length} bytes from ${peer} in ${ms} ms, sha256 ${sha(data).slice(0, 16)}…${detail} -> ${file}`;
  console.log(line);
  writeFileSync(join(out, 'jobs.log'), line + '\n', { flag: 'a' });
}

createServer((socket) => {
  const peer = `${socket.remoteAddress}:${socket.remotePort}`;
  const startedAt = Date.now();
  let chunks = [];
  let timer;
  let done = false;
  const flush = () => {
    if (done) return;
    done = true;
    finish(chunks, peer, startedAt);
    chunks = [];
  };
  socket.on('data', (c) => {
    chunks.push(c);
    clearTimeout(timer);
    timer = setTimeout(() => {
      flush();
      socket.end();
    }, 1500);
  });
  socket.on('end', () => {
    clearTimeout(timer);
    flush();
  });
  socket.on('error', () => {});
}).listen(port, '0.0.0.0', () => {
  console.log(`mock printer on 0.0.0.0:${port}; golden ${golden.length} bytes sha256 ${sha(golden).slice(0, 16)}…; jobs -> ${out}`);
});
