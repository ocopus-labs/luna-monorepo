import type { IncomingMessage, ServerResponse } from 'http';
import { BadRequestException } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import * as cookie from 'cookie';
import etag from 'etag';
import fresh from 'fresh';
import { compileTrustProxy, type TrustProxySetting } from './http-platform';

/**
 * Fastify platform (HTTP_PLATFORM=fastify). The API keeps its Express-style
 * middleware (body-parser, cors, cookie-parser, compression, the device and
 * Better Auth guards): they run unchanged under @fastify/middie on the raw
 * Node request/response, in the same order as under Express, so parsing
 * limits, CORS headers, raw webhook bodies and error shapes stay identical.
 * What Fastify replaces is the router, the request/reply pipeline and
 * serialization. This module holds the few pieces that bridge the two:
 *
 * - the adapter options that match Express routing (case-insensitive,
 *   trailing slash ignored, no practical parameter length cap);
 * - pass-through content-type parsers, because body-parser has already read
 *   the body by the time Fastify would;
 * - `request.cookies` / `rawBody` / `ocopusDevice`, read from the raw request
 *   the middleware wrote them to;
 * - the Express response methods controllers call on `@Res()` (`set`,
 *   `setHeader`, `json`, `cookie`, `clearCookie`, `headersSent`, `vary`),
 *   with Express semantics (cookie `maxAge` in ms, charset on Content-Type);
 * - weak ETags and 304s on fresh GET/HEAD, as Express's `res.send` does.
 */

/** Express accepts any parameter length; find-my-way defaults to 100. */
const MAX_PARAM_LENGTH = 8192;

/** `String(v)` for the primitives Express stringifies; objects as JSON. */
function toText(v: unknown): string {
  switch (typeof v) {
    case 'string':
      return v;
    case 'number':
    case 'boolean':
    case 'bigint':
    case 'symbol':
      return v.toString();
    case 'undefined':
      return 'undefined';
    default:
      return v === null ? 'null' : (JSON.stringify(v) ?? '');
  }
}
/** Node's own `requestTimeout` default, which Express runs with. */
const REQUEST_TIMEOUT_MS = 300_000;

/**
 * Errors from the Express middleware reach Nest's exception layer through
 * the adapter's `mapException`. The Express adapter turns body-parser's
 * `SyntaxError` (invalid JSON) and a bad percent-encoding's `URIError` into a
 * 400; the Fastify one only knows Fastify's own errors, so without this an
 * invalid JSON body would be a 500.
 */
class ExpressParityFastifyAdapter extends FastifyAdapter {
  override mapException(error: unknown): unknown {
    if (error instanceof SyntaxError || error instanceof URIError) {
      return new BadRequestException(error.message);
    }
    return super.mapException(error);
  }

  /**
   * What the Express adapter sends for a handler's return value, where the
   * two differ: `null` is an empty body there (`res.send()`), not `"null"`;
   * a string, number or boolean goes out as text with Express's default
   * `text/html; charset=utf-8` unless the handler set a type.
   */
  override reply(
    response: Parameters<FastifyAdapter['reply']>[0],
    body: unknown,
    statusCode?: number,
  ) {
    if (body === null) return super.reply(response, undefined, statusCode);
    if (
      body !== undefined &&
      typeof body !== 'object' &&
      typeof body !== 'function'
    ) {
      const r = response as {
        getHeader?: (n: string) => unknown;
        header?: (n: string, v: string) => unknown;
      };
      if (
        typeof r.header === 'function' &&
        r.getHeader?.('content-type') === undefined
      ) {
        r.header('content-type', 'text/html; charset=utf-8');
      }
      return super.reply(response, toText(body), statusCode);
    }
    return super.reply(response, body, statusCode);
  }
}

/**
 * `trustProxy` is handed over compiled, not as the raw setting: Fastify 5
 * treats a numeric hop count as "trust nothing" (it fails closed), while
 * Express trusts that many hops. TRUST_PROXY=1 is the production default, so
 * passing `1` through would give every client behind the proxy the proxy's
 * address and collapse every per-IP limit into one bucket.
 */
export function createFastifyAdapter(trustProxy: TrustProxySetting) {
  return new ExpressParityFastifyAdapter({
    trustProxy: compileTrustProxy(trustProxy),
    requestTimeout: REQUEST_TIMEOUT_MS,
    routerOptions: {
      caseSensitive: false,
      ignoreTrailingSlash: true,
      maxParamLength: MAX_PARAM_LENGTH,
    },
  });
}

type RawRequest = IncomingMessage & {
  cookies?: Record<string, string>;
  signedCookies?: Record<string, string>;
  rawBody?: string;
  body?: unknown;
  ocopusDevice?: unknown;
  path?: string;
};

type NodeMiddleware = (
  req: RawRequest,
  res: ServerResponse,
  next: (err?: unknown) => void,
) => void;

/**
 * Express `app.use(prefix, ...fns)` for middleware that must see the whole
 * URL (Better Auth's Node handler resolves its routes from `req.url`, so the
 * prefix stripping middie does would break it). Matches `prefix` and
 * `prefix/...`, case-insensitively, and gives the chain Express's
 * mount-relative `req.path`.
 */
export function mountAt(
  prefix: string,
  ...fns: NodeMiddleware[]
): NodeMiddleware {
  const lower = prefix.toLowerCase();
  return (req, res, next) => {
    const url = req.url ?? '/';
    const q = url.indexOf('?');
    const path = (q >= 0 ? url.slice(0, q) : url).toLowerCase();
    if (path !== lower && !path.startsWith(`${lower}/`)) return next();
    req.path = url.slice(prefix.length, q >= 0 ? q : undefined) || '/';
    let i = 0;
    const step = (err?: unknown): void => {
      if (err !== undefined && err !== null) return next(err);
      const fn = fns[i++];
      if (!fn) return next();
      try {
        fn(req, res, step);
      } catch (e) {
        next(e);
      }
    };
    step();
  };
}

/** `mime-types`' charset rule as Express 5's `res.set('Content-Type')` applies it. */
function withCharset(value: string): string {
  if (/;\s*charset=/i.test(value)) return value;
  const type = value.split(';')[0].trim().toLowerCase();
  if (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type === 'application/javascript'
  ) {
    return `${value}; charset=utf-8`;
  }
  return value;
}

interface ExpressCookieOptions extends cookie.CookieSerializeOptions {
  maxAge?: number;
  signed?: boolean;
}

/** Express 5's `res.cookie` value/option handling (maxAge in ms, path `/`). */
function serializeCookie(
  name: string,
  value: unknown,
  options: ExpressCookieOptions = {},
): string {
  const opts: ExpressCookieOptions = { ...options };
  if (opts.signed) {
    throw new Error('Signed cookies are not supported on this API.');
  }
  const val =
    typeof value === 'object' && value !== null
      ? `j:${JSON.stringify(value)}`
      : toText(value);
  if (opts.maxAge != null) {
    const maxAge = opts.maxAge - 0;
    if (!Number.isNaN(maxAge)) {
      opts.expires = new Date(Date.now() + maxAge);
      opts.maxAge = Math.floor(maxAge / 1000);
    }
  }
  if (opts.path == null) opts.path = '/';
  return cookie.serialize(name, val, opts);
}

function rawGetter<K extends keyof RawRequest>(key: K) {
  return {
    getter(this: FastifyRequest) {
      return (this.raw as RawRequest)[key];
    },
    setter(this: FastifyRequest, value: RawRequest[K]) {
      (this.raw as RawRequest)[key] = value;
    },
  };
}

/**
 * Request getters and Express reply methods, plus the ETag hook. Call right
 * after the app is created, before any route is registered.
 */
export function installFastifyCompat(instance: FastifyInstance): void {
  for (const key of [
    'cookies',
    'signedCookies',
    'rawBody',
    'ocopusDevice',
  ] as const) {
    // Decorator getter/setter pair; the cast is the decorator's typing.
    instance.decorateRequest(key, rawGetter(key) as never);
  }

  instance.decorateReply('headersSent', {
    getter(this: FastifyReply) {
      return this.raw.headersSent;
    },
  } as never);

  instance.decorateReply(
    'setHeader',
    function (this: FastifyReply, name: string, value: unknown) {
      this.header(name, value);
      return this;
    },
  );

  instance.decorateReply(
    'set',
    function (
      this: FastifyReply,
      field: string | Record<string, unknown>,
      val?: unknown,
    ) {
      if (typeof field === 'object') {
        for (const [key, value] of Object.entries(field)) {
          (this as unknown as { set(k: string, v: unknown): void }).set(
            key,
            value,
          );
        }
        return this;
      }
      let value: string | string[] = Array.isArray(val)
        ? val.map(String)
        : toText(val);
      if (field.toLowerCase() === 'content-type') {
        if (Array.isArray(value)) {
          throw new TypeError('Content-Type cannot be set to an Array');
        }
        value = withCharset(value);
      }
      this.header(field, value);
      return this;
    },
  );

  instance.decorateReply('vary', function (this: FastifyReply, field: string) {
    const current = this.getHeader('vary');
    const existing = String(current ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    if (
      !existing.includes('*') &&
      !existing.some((v) => v.toLowerCase() === field.toLowerCase())
    ) {
      this.header('vary', [...existing, field].join(', '));
    }
    return this;
  });

  // Express `res.json`. After `toNodeHttp` hijacked the reply (a stream that
  // failed before writing), Fastify no longer sends, so write to Node.
  instance.decorateReply('json', function (this: FastifyReply, body: unknown) {
    const payload = JSON.stringify(body);
    if (this.sent) {
      const raw = this.raw;
      if (!raw.headersSent) {
        for (const [name, value] of Object.entries(this.getHeaders())) {
          if (value !== undefined) raw.setHeader(name, value);
        }
        raw.statusCode = this.statusCode;
        raw.setHeader('Content-Type', 'application/json; charset=utf-8');
        raw.setHeader('Content-Length', Buffer.byteLength(payload));
      }
      if (!raw.writableEnded) raw.end(raw.headersSent ? undefined : payload);
      return this;
    }
    if (!this.hasHeader('content-type')) {
      this.header('content-type', 'application/json; charset=utf-8');
    }
    return this.send(payload);
  });

  instance.decorateReply(
    'cookie',
    function (
      this: FastifyReply,
      name: string,
      value: unknown,
      options?: ExpressCookieOptions,
    ) {
      this.header('set-cookie', serializeCookie(name, value, options));
      return this;
    },
  );

  instance.decorateReply(
    'clearCookie',
    function (
      this: FastifyReply,
      name: string,
      options?: ExpressCookieOptions,
    ) {
      const opts: ExpressCookieOptions = {
        path: '/',
        ...options,
        expires: new Date(1),
      };
      delete opts.maxAge;
      this.header('set-cookie', serializeCookie(name, '', opts));
      return this;
    },
  );

  // Express's `res.send`: a weak ETag on every string/Buffer body, and a 304
  // without body when a GET/HEAD's validators show the client's copy fresh.
  instance.addHook('onSend', (request, reply, payload, done) => {
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) {
      done(null, payload);
      return;
    }
    if (!reply.hasHeader('etag')) {
      reply.header('etag', etag(payload, { weak: true }));
    }
    const status = reply.statusCode;
    const method = request.method;
    if (
      (method === 'GET' || method === 'HEAD') &&
      ((status >= 200 && status < 300) || status === 304) &&
      fresh(request.headers, {
        etag: reply.getHeader('etag'),
        'last-modified': reply.getHeader('last-modified'),
      })
    ) {
      reply.code(304);
      reply.removeHeader('content-type');
      reply.removeHeader('content-length');
      reply.removeHeader('transfer-encoding');
      done(null, '');
      return;
    }
    done(null, payload);
  });
}

/**
 * Hand Fastify the body the Express parsers (run as middleware, before
 * Fastify's own parsing) left on the raw request, without reading the
 * stream again. Replaces Fastify's built-in JSON and text parsers and the
 * pass-everything parsers the Better Auth module installs on Fastify, and
 * catches every other type so Fastify never answers 415 where Express would
 * have passed the request on with no body. Multipart stays with
 * @fastify/multipart (the upload interceptor). Call after `app.init()`.
 */
export function installPassthroughBodyParsers(instance: FastifyInstance): void {
  const passthrough = (
    req: FastifyRequest,
    _payload: unknown,
    done: (err: Error | null, body?: unknown) => void,
  ) => done(null, (req.raw as RawRequest).body);
  for (const type of [
    'application/json',
    'application/x-www-form-urlencoded',
    'text/plain',
  ]) {
    if (instance.hasContentTypeParser(type)) {
      instance.removeContentTypeParser(type);
    }
    instance.addContentTypeParser(type, passthrough);
  }
  if (instance.hasContentTypeParser('*')) {
    instance.removeContentTypeParser('*');
  }
  instance.addContentTypeParser('*', passthrough);
}
