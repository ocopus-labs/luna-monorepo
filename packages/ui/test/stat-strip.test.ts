import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import StatStrip from '../src/stat-strip/StatStrip.svelte';

const figures = (container: HTMLElement) =>
  [...container.querySelectorAll('dd > span:first-child')] as HTMLElement[];

describe('StatStrip long figures (QA HQ-2)', () => {
  it('keeps every figure at full size when they are short', () => {
    const { container } = render(StatStrip, {
      props: {
        stats: [
          { id: 'a', label: 'Owed', value: '₹0.00' },
          { id: 'b', label: 'Open', value: '6' },
        ],
      },
    });
    for (const f of figures(container)) expect(f.className).not.toContain('max-sm:text-');
  });

  it('steps the whole strip down on phones when one figure is long, never cutting it short', () => {
    const { container } = render(StatStrip, {
      props: {
        stats: [
          { id: 'a', label: 'Received, not billed', value: '₹9,88,356.00' },
          { id: 'b', label: 'Open', value: '6' },
        ],
      },
    });
    const all = figures(container);
    expect(all).toHaveLength(2);
    for (const f of all) {
      expect(f.className).toContain('max-sm:text-[1.25rem]');
      expect(f.className).toContain('max-sm:leading-7');
    }
    expect(all[0].textContent?.trim()).toBe('₹9,88,356.00');
  });
});
