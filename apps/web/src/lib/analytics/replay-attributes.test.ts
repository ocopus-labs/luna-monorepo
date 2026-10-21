import { describe, expect, it } from 'vitest';
import { maskReplayAttribute } from './posthog-client';

/**
 * Replay attribute masking: data-carrying attributes are masked, but the
 * page's own styles survive, or the recording plays back unstyled.
 */
describe('maskReplayAttribute', () => {
  it('keeps the stylesheet the recorder inlined for a <link>', () => {
    const css = '.bg-primary{background:var(--primary)}';
    expect(maskReplayAttribute('_cssText', css)).toBe(css);
  });

  it('keeps our built asset URLs, relative or absolute', () => {
    const rel = '/_app/immutable/assets/0.Bx1.css';
    expect(maskReplayAttribute('href', rel)).toBe(rel);
    const abs = 'https://frontend.rohitk06.in/_app/immutable/assets/0.Bx1.css';
    expect(maskReplayAttribute('href', abs)).toBe(abs);
  });

  it('masks any other URL or label', () => {
    expect(maskReplayAttribute('href', 'https://app.example.in/rohit-cafe/orders/42')).toBe('*');
    expect(maskReplayAttribute('href', 'https://app.example.in/_app/x?t=TOKEN')).toBe('*');
    expect(maskReplayAttribute('title', 'Asha Verma')).toBe('*');
    expect(maskReplayAttribute('class', 'bg-primary')).toBe('bg-primary');
  });
});
