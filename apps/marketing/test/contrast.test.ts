import { describe, expect, it } from 'vitest';
import { contrast } from '../src/lib/color';
import { BRAND } from '@ocopus/brand';
import { TONES, tonesWith, type Tone } from '../src/styles/tokens';

/** Text pairs need 4.5:1; UI parts and the focus ring 3:1 (WCAG 2.2 AA). */
const TEXT: ReadonlyArray<[fg: string, bg: string]> = [
  ['fg', 'bg'],
  ['fg', 'bg-2'],
  ['fg-muted', 'bg'],
  ['fg-muted', 'bg-2'],
  ['accent-text', 'bg'],
  ['accent-text', 'bg-2'],
  ['on-cta', 'cta'],
];
const UI: ReadonlyArray<[fg: string, bg: string]> = [
  ['accent', 'bg'],
  ['accent', 'bg-2'],
  ['cta', 'bg'],
];

describe.each([
  ['default tokens', TONES],
  [`${BRAND.name} accent`, tonesWith(BRAND.accent)],
])('token contrast: %s', (_label, tones) => {
  for (const tone of Object.keys(tones) as Tone[]) {
    const t = tones[tone] as unknown as Record<string, string>;
    for (const [fg, bg] of TEXT) {
      it(`${tone}: ${fg} on ${bg} ≥ 4.5`, () => expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5));
    }
    for (const [fg, bg] of UI) {
      it(`${tone}: ${fg} on ${bg} ≥ 3 (UI)`, () => expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3));
    }
  }
});
