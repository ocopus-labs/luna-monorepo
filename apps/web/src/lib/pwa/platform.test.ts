import { describe, expect, it } from 'vitest';
import { detectPlatform, hintEligible, installAction } from './platform';

const UA = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0 Mobile/15E148 Safari/604.1',
  ipadAsMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  android:
    'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  desktopChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:143.0) Gecko/20100101 Firefox/143.0',
};

describe('install platform (pwa-brief §2.1, §5.1)', () => {
  it('detects each install path', () => {
    expect(detectPlatform({ userAgent: UA.iphoneSafari })).toBe('ios-safari');
    expect(detectPlatform({ userAgent: UA.iphoneChrome })).toBe('ios-other');
    expect(detectPlatform({ userAgent: UA.ipadAsMac, maxTouchPoints: 5 })).toBe('ios-safari');
    expect(detectPlatform({ userAgent: UA.ipadAsMac, maxTouchPoints: 0 })).toBe('safari-mac');
    expect(detectPlatform({ userAgent: UA.android })).toBe('android');
    expect(detectPlatform({ userAgent: UA.desktopChrome })).toBe('desktop-chromium');
    expect(detectPlatform({ userAgent: UA.firefox })).toBe('firefox');
    expect(detectPlatform({ userAgent: 'curl/8' })).toBe('unknown');
  });

  it('picks the install action, hidden once installed or unsupported', () => {
    expect(installAction({ platform: 'android', installed: false, promptable: true })).toBe(
      'prompt',
    );
    expect(installAction({ platform: 'android', installed: true, promptable: true })).toBeNull();
    expect(
      installAction({ platform: 'desktop-chromium', installed: false, promptable: false }),
    ).toBeNull();
    expect(installAction({ platform: 'ios-safari', installed: false, promptable: false })).toBe(
      'ios-sheet',
    );
    expect(installAction({ platform: 'ios-other', installed: false, promptable: false })).toBe(
      'ios-sheet',
    );
    expect(installAction({ platform: 'firefox', installed: false, promptable: false })).toBe(
      'instructions',
    );
    expect(installAction({ platform: 'safari-mac', installed: false, promptable: false })).toBe(
      'instructions',
    );
    expect(installAction({ platform: 'unknown', installed: false, promptable: false })).toBeNull();
  });

  it('shows the hint from the third session, once, and only with a real install path', () => {
    expect(hintEligible({ sessions: 2, dismissed: false, action: 'prompt' })).toBe(false);
    expect(hintEligible({ sessions: 3, dismissed: false, action: 'prompt' })).toBe(true);
    expect(hintEligible({ sessions: 9, dismissed: false, action: 'ios-sheet' })).toBe(true);
    expect(hintEligible({ sessions: 9, dismissed: true, action: 'prompt' })).toBe(false);
    expect(hintEligible({ sessions: 9, dismissed: false, action: 'instructions' })).toBe(false);
    expect(hintEligible({ sessions: 9, dismissed: false, action: null })).toBe(false);
  });
});
