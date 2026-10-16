import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import type { FastifyInstance } from 'fastify';
import {
  createFastifyAdapter,
  installFastifyCompat,
  installPassthroughBodyParsers,
  mountAt,
} from './fastify-platform';

type Mw = (req: any, res: any, next: (err?: unknown) => void) => void;

/** A bare adapter wired like main.ts: middie, compat layer, parsers. */
async function makeApp(
  setup: (use: (...args: any[]) => void, f: FastifyInstance) => void,
  trustProxy: boolean | number | string = 1,
) {
  const adapter = createFastifyAdapter(trustProxy);
  const f = adapter.getInstance() as unknown as FastifyInstance;
  installFastifyCompat(f);
  await adapter.init(); // registers middie
  setup((...args: any[]) => adapter.use(...args), f);
  installPassthroughBodyParsers(f);
  await f.ready();
  return f;
}

describe('createFastifyAdapter', () => {
  it('resolves request.ip with Express hop-count semantics (TRUST_PROXY=1)', async () => {
    const f = await makeApp((_use, app) => {
      app.get('/ip', (req, reply) => reply.send({ ip: req.ip }));
    }, 1);
    const res = await f.inject({
      url: '/ip',
      headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.9' },
    });
    // One trusted hop: the proxy (socket peer) is trusted, the address it
    // appended is the client; the client-written left entry is ignored.
    expect(res.json()).toEqual({ ip: '203.0.113.9' });
    await f.close();
  });

  it('maps invalid JSON to a 400 and replies to null/strings as Express does', async () => {
    const adapter = createFastifyAdapter(1);
    expect(adapter.mapException(new SyntaxError('bad json'))).toMatchObject({
      status: 400,
    });
    const f = adapter.getInstance() as unknown as FastifyInstance;
    f.get('/null', (_req, reply) => adapter.reply(reply, null));
    f.get('/str', (_req, reply) => adapter.reply(reply, 'hi'));
    f.get('/num', (_req, reply) => adapter.reply(reply, 5));
    f.get('/typed', (_req, reply) => {
      reply.header('content-type', 'text/plain; charset=utf-8');
      return adapter.reply(reply, 'ok');
    });
    await f.ready();
    const n = await f.inject({ url: '/null' });
    expect(n.body).toBe('');
    const s = await f.inject({ url: '/str' });
    expect(s.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(s.body).toBe('hi');
    expect((await f.inject({ url: '/num' })).body).toBe('5');
    expect((await f.inject({ url: '/typed' })).headers['content-type']).toBe(
      'text/plain; charset=utf-8',
    );
    await f.close();
  });

  it('routes case-insensitively and ignores a trailing slash, like Express', async () => {
    const f = await makeApp((_use, app) => {
      app.get('/api/v1/things', (_req, reply) => reply.send({ ok: true }));
    });
    expect((await f.inject({ url: '/API/V1/Things' })).statusCode).toBe(200);
    expect((await f.inject({ url: '/api/v1/things/' })).statusCode).toBe(200);
    await f.close();
  });
});

describe('installFastifyCompat', () => {
  it('exposes cookie-parser cookies on the Fastify request', async () => {
    const f = await makeApp((use, app) => {
      use(cookieParser() as Mw);
      app.get('/c', (req, reply) =>
        reply.send({ cookies: (req as any).cookies }),
      );
    });
    const res = await f.inject({
      url: '/c',
      headers: { cookie: 'a=1; b=two' },
    });
    expect(res.json()).toEqual({ cookies: { a: '1', b: 'two' } });
    await f.close();
  });

  it('gives replies Express set/setHeader/json/cookie/clearCookie semantics', async () => {
    const f = await makeApp((_use, app) => {
      app.get('/r', (_req, reply) => {
        const r = reply as any;
        r.set({ 'Content-Type': 'text/csv', 'X-One': '1' });
        r.setHeader('X-Two', '2');
        r.cookie('sid', 'abc', { httpOnly: true, maxAge: 60_000 });
        r.clearCookie('old');
        return r.send('a,b\n');
      });
      app.get('/j', (_req, reply) =>
        (reply as any).status(418).json({ hi: 1 }),
      );
    });
    const res = await f.inject({ url: '/r' });
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['x-one']).toBe('1');
    expect(res.headers['x-two']).toBe('2');
    const cookies = res.headers['set-cookie'] as string[];
    expect(cookies[0]).toMatch(
      /^sid=abc; Max-Age=60; Path=\/; Expires=.+; HttpOnly$/,
    );
    expect(cookies[1]).toMatch(
      /^old=; Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT$/,
    );
    const j = await f.inject({ url: '/j' });
    expect(j.statusCode).toBe(418);
    expect(j.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(j.json()).toEqual({ hi: 1 });
    await f.close();
  });

  it('sends weak ETags and answers a fresh GET with 304, as res.send does', async () => {
    const f = await makeApp((_use, app) => {
      app.get('/e', (_req, reply) => reply.send({ v: 1 }));
      app.post('/e', (_req, reply) => reply.send({ v: 1 }));
    });
    const first = await f.inject({ url: '/e' });
    const tag = first.headers.etag as string;
    expect(tag).toMatch(/^W\/"/);
    const again = await f.inject({
      url: '/e',
      headers: { 'if-none-match': tag },
    });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');
    const post = await f.inject({
      method: 'POST',
      url: '/e',
      headers: { 'if-none-match': tag },
    });
    expect(post.statusCode).toBe(200);
    await f.close();
  });
});

describe('installPassthroughBodyParsers', () => {
  it('hands Fastify the body body-parser already read, with the raw body', async () => {
    const f = await makeApp((use, app) => {
      use(
        '/webhook/x',
        bodyParser.json({
          verify: (req: any, _res, buf) => {
            req.rawBody = buf.toString('utf8');
          },
        }) as Mw,
      );
      use('/api', bodyParser.json({ limit: '5mb' }) as Mw);
      app.post('/api/echo', (req, reply) => reply.send({ body: req.body }));
      app.post('/webhook/x', (req, reply) =>
        reply.send({ body: req.body, raw: (req as any).rawBody }),
      );
      app.post('/other', (req, reply) =>
        reply.send({ body: req.body ?? null }),
      );
    });
    const echo = await f.inject({
      method: 'POST',
      url: '/api/echo',
      payload: { a: 1 },
    });
    expect(echo.json()).toEqual({ body: { a: 1 } });
    const hook = await f.inject({
      method: 'POST',
      url: '/webhook/x',
      headers: { 'content-type': 'application/json' },
      payload: '{"b": 2}',
    });
    expect(hook.json()).toEqual({ body: { b: 2 }, raw: '{"b": 2}' });
    // No parser for this path or type, as under Express: no body, no 415.
    const other = await f.inject({
      method: 'POST',
      url: '/other',
      headers: { 'content-type': 'application/xml' },
      payload: '<a/>',
    });
    expect(other.statusCode).toBe(200);
    expect(other.json()).toEqual({ body: null });
    await f.close();
  });
});

describe('mountAt', () => {
  it('matches the prefix case-insensitively, keeps req.url whole and sets req.path', async () => {
    const seen: Array<{ url: string; path: string }> = [];
    const f = await makeApp((use, app) => {
      use(
        mountAt('/api/auth', (req, res) => {
          seen.push({ url: req.url, path: req.path });
          res.statusCode = 200;
          res.end('handled');
        }),
      );
      app.get('/api/authx', (_req, reply) => reply.send('route'));
    });
    expect((await f.inject({ url: '/API/auth/sign-out?x=1' })).body).toBe(
      'handled',
    );
    expect((await f.inject({ url: '/api/auth' })).body).toBe('handled');
    expect((await f.inject({ url: '/api/authx' })).body).toBe('route');
    expect(seen).toEqual([
      { url: '/API/auth/sign-out?x=1', path: '/sign-out' },
      { url: '/api/auth', path: '/' },
    ]);
    await f.close();
  });
});
