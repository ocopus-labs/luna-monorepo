import type { Request, Response } from 'express';
import { useSecureCookies } from 'src/lib/common/utils/cookie-security.util';
import {
  QR_DEVICE_COOKIE,
  QR_DEVICE_COOKIE_MAX_AGE_MS,
  QR_DEVICE_HEADER,
  resolveQrDevice,
  type QrDevice,
} from './qr-abuse';

/**
 * The QR device (BE-OO-27): the first-party `qr_did` cookie, else the web
 * app's `x-device-id` header (its localStorage uuid), else a new id. The
 * cookie is (re)set whenever the request didn't bring it, so the device keeps
 * one id across reloads. Only an HMAC of it is ever stored. Shared by the QR
 * order routes and the call-staff routes.
 */
export function qrDeviceFromRequest(req: Request, res: Response): QrDevice {
  const cookie = (req.cookies as Record<string, unknown> | undefined)?.[
    QR_DEVICE_COOKIE
  ];
  const device = resolveQrDevice(cookie, req.headers[QR_DEVICE_HEADER]);
  if (cookie !== device.id) {
    res.cookie(QR_DEVICE_COOKIE, device.id, {
      httpOnly: true,
      sameSite: 'lax',
      secure: useSecureCookies(
        process.env.AUTH_BASE_URL || 'http://localhost:3000',
      ),
      maxAge: QR_DEVICE_COOKIE_MAX_AGE_MS,
      path: '/',
    });
  }
  return device;
}
