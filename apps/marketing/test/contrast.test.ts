import { describe, expect, it } from 'vitest';
import { contrast } from '../src/lib/color';
import { PHASES, type Phase } from '../src/styles/tokens';

/** Text pairs need 4.5:1; UI parts and the focus ring 3:1 (WCAG 2.2 AA). */
const TEXT: ReadonlyArray<[fg: string, bg: string]> = [
  ['ink', 'paper'],
  ['ink', 'paper-2'],
  ['ink-muted', 'paper'],
  ['ink-muted', 'paper-2'],
  ['accent-text', 'paper'],
  ['accent-text', 'paper-2'],
  ['on-accent', 'accent'],
  ['on-heat', 'heat'],
  ['on-chili', 'chili'],
];
const UI: ReadonlyArray<[fg: string, bg: string]> = [
  ['accent', 'paper'],
  ['accent', 'paper-2'],
  ['chili', 'paper-2'],
  ['ink-muted', 'paper'],
];

describe('token contrast, every phase of the day arc', () => {
  for (const phase of Object.keys(PHASES) as Phase[]) {
    const t = PHASES[phase] as unknown as Record<string, string>;
    for (const [fg, bg] of TEXT) {
      it(`${phase}: ${fg} on ${bg} ≥ 4.5`, () => {
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
    const ui = phase === 'night' || phase === 'rush' ? [...UI, ['heat', 'paper'] as [string, string]] : UI;
    for (const [fg, bg] of ui) {
      it(`${phase}: ${fg} on ${bg} ≥ 3 (UI)`, () => {
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(3);
      });
    }
  }
});
