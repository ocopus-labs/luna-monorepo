import { qrPlaceHourlyLimit } from './qr-throttle.util';

describe('qrPlaceHourlyLimit', () => {
  it('defaults to 20 an hour', () => {
    expect(qrPlaceHourlyLimit({})).toBe(20);
  });

  it('honours QR_PLACE_HOURLY_LIMIT outside production', () => {
    expect(
      qrPlaceHourlyLimit({
        NODE_ENV: 'development',
        QR_PLACE_HOURLY_LIMIT: '5000',
      }),
    ).toBe(5000);
    expect(
      qrPlaceHourlyLimit({ NODE_ENV: 'test', QR_PLACE_HOURLY_LIMIT: '50' }),
    ).toBe(50);
  });

  it('ignores it in production', () => {
    expect(
      qrPlaceHourlyLimit({
        NODE_ENV: 'production',
        QR_PLACE_HOURLY_LIMIT: '5000',
      }),
    ).toBe(20);
  });

  it.each(['', 'abc', '0', '-3', '2.5'])('falls back to 20 for %p', (v) => {
    expect(
      qrPlaceHourlyLimit({ NODE_ENV: 'development', QR_PLACE_HOURLY_LIMIT: v }),
    ).toBe(20);
  });
});
