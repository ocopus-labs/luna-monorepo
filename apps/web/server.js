/**
 * Production entry (`node server.js`, pwa-brief §4.8, PWA-07): adapter-node's
 * handler behind one middleware that sets the service worker's headers,
 * which the built-in static server can't. Same env as `node build` (PORT,
 * HOST, ORIGIN, API_ORIGIN, …). `BUILD_DIR` picks another build (tests).
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { swHeaders } from './sw-headers.js';

const dir = resolve(process.env.BUILD_DIR ?? 'build');
const { handler } = await import(pathToFileURL(resolve(dir, 'handler.js')).href);

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

createServer((req, res) => {
  swHeaders(req.url, (name, value) => res.setHeader(name, value));
  handler(req, res, () => {
    res.statusCode = 404;
    res.end('Not found');
  });
}).listen(port, host, () => {
  console.log(`Listening on http://${host}:${port}`);
});
