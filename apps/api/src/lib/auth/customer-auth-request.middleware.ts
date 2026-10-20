import { toServerLocale } from '../i18n/locale';
import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { frontendOrigins, guestOrigin, resolveClientIp } from '../common/utils';
import { guestDeviceId } from '../common/utils/qr-throttle.util';
import { runWithCustomerOtpContext } from './customer-otp-context';

/**
 * Guards the Better Auth customer handler, which is mounted directly on Express
 * (outside the Nest pipeline) and so is not covered by Nest guards.
 *
 * Two jobs:
 *
 * 1. **Origin enforcement.** Better Auth's own trusted-origin check does not
 *    cover `phone-number/send-otp`, so any site could trigger an OTP — CORS
 *    blocks reading the response but not the send, which costs real SMS spend.
 *    A request carrying an untrusted `Origin` is rejected before it reaches the
 *    handler.
 *
 * 2. **IP propagation.** Establishes the async context that lets the `sendOTP`
 *    callback apply its per-IP limit (see customer-otp-context.ts).
 *
 * A *missing* Origin is allowed through, matching Better Auth's own behaviour:
 * non-browser callers (native apps, server-to-server) legitimately omit it, and
 * the abuse vector being closed here is specifically a browser on a hostile
 * page — which cannot suppress the header.
 */

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createCustomerAuthRequestMiddleware() {
  const logger = new Logger('CustomerAuthRequest');

  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;

    if (origin && MUTATING_METHODS.has(req.method.toUpperCase())) {
      const trusted = [
        process.env.CUSTOMER_AUTH_BASE_URL || 'http://localhost:3000',
        ...frontendOrigins(),
        // The storefront's own origin (PR D1, GUEST_ORIGIN).
        guestOrigin(),
      ];

      if (!trusted.includes(origin.replace(/\/$/, ''))) {
        logger.warn(
          { event: 'customer.auth_origin_rejected', origin, path: req.path },
          'Rejected customer auth request from untrusted origin',
        );
        res
          .status(403)
          .json({ message: 'Invalid origin', code: 'INVALID_ORIGIN' });
        return;
      }
    }

    runWithCustomerOtpContext(
      {
        ip: resolveClientIp(req),
        locale: requestGuestLocale(req),
        deviceId: guestDeviceId({
          cookies: req.cookies ?? cookieJar(req.headers.cookie),
          headers: req.headers,
        }),
      },
      () => next(),
    );
  };
}

/** `qr_did` from the raw Cookie header (this handler runs before cookie-parser). */
function cookieJar(header: string | undefined): Record<string, string> {
  const m = /(?:^|;\s*)qr_did=([A-Za-z0-9_-]{16,64})/.exec(header ?? '');
  return m ? { qr_did: m[1] } : {};
}

/** The guest page language this request carries (cookie, then Accept-Language). */
export function requestGuestLocale(req: Request): string | null {
  const cookie = /(?:^|;\s*)ocopus-guest-locale=([a-z-]{2,10})/i.exec(
    req.headers.cookie ?? '',
  );
  const fromCookie = toServerLocale(cookie?.[1]);
  if (fromCookie) return fromCookie;
  const header = req.headers['accept-language'];
  for (const part of (typeof header === 'string' ? header : '').split(',')) {
    const l = toServerLocale(part.split(';')[0]);
    if (l) return l;
  }
  return null;
}
