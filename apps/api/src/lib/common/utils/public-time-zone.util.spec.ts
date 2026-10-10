import { publicTimeZone } from './public-time-zone.util';

describe('publicTimeZone', () => {
  it('keeps a real stored zone', () => {
    expect(publicTimeZone('Asia/Dubai')).toBe('Asia/Dubai');
  });

  it.each([null, undefined, '', 'UTC', 'Not/AZone'])(
    'falls back to Asia/Kolkata for %p',
    (zone) => {
      expect(publicTimeZone(zone)).toBe('Asia/Kolkata');
    },
  );
});
