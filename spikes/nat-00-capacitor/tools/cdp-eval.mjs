#!/usr/bin/env node
/**
 * Emulator/dev helper: evaluate JS in the spike's WebView over the Chrome
 * DevTools protocol (the spike enables WebView debugging). Used to drive the
 * emulator proof (sign in, navigate) without tapping coordinates.
 *
 *   node tools/cdp-eval.mjs "<js expression>" [--await]
 *
 * Forwards tcp:9333 to the app's webview_devtools_remote_<pid> socket first.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const sdk = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const pid = execFileSync(adb, ['shell', 'pidof', 'com.ocopuslabs.luna.spike']).toString().trim().split(/\s+/)[0];
if (!pid) throw new Error('app not running');
execFileSync(adb, ['forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`]);
const pages = await (await fetch('http://127.0.0.1:9333/json')).json();
const page = pages.find((p) => p.type === 'page' && !p.url.startsWith('about:')) ?? pages[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
const expression = process.argv[2] ?? 'location.href';
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id !== 1) return;
  const r = msg.result?.result;
  console.log(r?.type === 'string' ? r.value : JSON.stringify(r?.value ?? msg.result ?? msg.error));
  ws.close();
};
ws.send(
  JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: { expression, awaitPromise: process.argv.includes('--await'), returnByValue: true },
  }),
);
