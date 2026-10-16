import etag from 'etag';
import type { IncomingMessage, ServerResponse } from 'http';

/**
 * Platform-neutral response helpers for code that runs outside Nest's own
 * serialization: the Express-style middlewares in front of the API (device
 * signatures, Better Auth guards) and the handlers that stream to the Node
 * response (MCP, the assistant). Under Express they get an Express
 * `Response`; under Fastify a raw Node `ServerResponse` (middleware run by
 * @fastify/middie) or a Fastify reply (`@Res()`).
 */

interface ExpressLikeResponse {
  status(code: number): { json(body: unknown): unknown };
}

function isExpressLike(res: unknown): res is ExpressLikeResponse {
  const r = res as { status?: unknown; json?: unknown } | null;
  return typeof r?.status === 'function' && typeof r?.json === 'function';
}

/**
 * Answer with a JSON body. An Express response (or a Fastify reply, which the
 * compat layer gives `json`) answers through its own `status().json()`, so
 * Express behaviour is byte-for-byte unchanged; a raw Node response gets the
 * same status, `application/json; charset=utf-8` and body.
 */
export function sendJson(res: unknown, status: number, body: unknown): void {
  if (isExpressLike(res)) {
    res.status(status).json(body);
    return;
  }
  const raw = res as ServerResponse;
  const payload = JSON.stringify(body);
  raw.statusCode = status;
  raw.setHeader('Content-Type', 'application/json; charset=utf-8');
  raw.setHeader('Content-Length', Buffer.byteLength(payload));
  raw.setHeader('ETag', etag(payload, { weak: true }));
  raw.end(payload);
}

/**
 * Add `field` to the response's `Vary` header (what Express's `res.vary`
 * does for a single field name), for raw Node responses.
 */
export function appendVary(res: ServerResponse, field: string): void {
  const express = res as unknown as { vary?: (f: string) => unknown };
  if (typeof express.vary === 'function') {
    express.vary(field);
    return;
  }
  const current = res.getHeader('Vary');
  const existing = (
    Array.isArray(current) ? current.join(',') : String(current ?? '')
  )
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (existing.includes('*')) return;
  if (existing.some((v) => v.toLowerCase() === field.toLowerCase())) return;
  res.setHeader('Vary', [...existing, field].join(', '));
}

interface FastifyReplyLike {
  raw: ServerResponse;
  hijack(): unknown;
  getHeaders(): Record<string, unknown>;
}

interface FastifyRequestLike {
  raw: IncomingMessage;
}

function isFastifyReply(res: unknown): res is FastifyReplyLike {
  const r = res as { raw?: unknown; hijack?: unknown } | null;
  return !!r?.raw && typeof r.hijack === 'function';
}

/**
 * The Node request and response behind `@Req()` / `@Res()`, for handlers
 * that hand them to a library writing to the socket itself (the MCP
 * transport, the AI SDK's UI message stream). Under Express both already are
 * Node objects. Under Fastify the reply is hijacked first (Fastify then
 * leaves the response alone), and the headers already set on the reply (CORS,
 * `Vary`) are copied to the Node response, as Express would have sent them.
 */
export function toNodeHttp<Req, Res>(
  req: Req,
  res: Res,
): { req: IncomingMessage; res: ServerResponse } {
  if (!isFastifyReply(res)) {
    return {
      req: req as unknown as IncomingMessage,
      res: res as unknown as ServerResponse,
    };
  }
  return {
    req: (req as unknown as FastifyRequestLike).raw,
    res: toNodeResponse(res),
  };
}

/** {@link toNodeHttp} for a handler that only needs the response. */
export function toNodeResponse<Res>(res: Res): ServerResponse {
  if (!isFastifyReply(res)) return res as unknown as ServerResponse;
  const raw = res.raw;
  if (!raw.headersSent) {
    for (const [name, value] of Object.entries(res.getHeaders())) {
      if (value !== undefined && !raw.hasHeader(name)) {
        raw.setHeader(name, value as string | string[] | number);
      }
    }
  }
  res.hijack();
  return raw;
}
