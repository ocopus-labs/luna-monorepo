/** The public QR order route's hourly limit per IP. */
export const QR_PLACE_HOURLY_LIMIT_DEFAULT = 20;

/**
 * Hourly limit for `POST /public/order/:slug/place`. `QR_PLACE_HOURLY_LIMIT`
 * raises it for local e2e runs only: it is ignored when `NODE_ENV` is
 * `production`, and anything that isn't a positive integer falls back to 20.
 * Read once, when the controller's decorators are evaluated.
 *
 * @manifestValue 20
 */
export function qrPlaceHourlyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  if (env.NODE_ENV === 'production') return QR_PLACE_HOURLY_LIMIT_DEFAULT;
  const raw = env.QR_PLACE_HOURLY_LIMIT;
  const n = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : QR_PLACE_HOURLY_LIMIT_DEFAULT;
}
