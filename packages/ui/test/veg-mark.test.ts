import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import VegMark from '../src/veg-mark/VegMark.svelte';
import { expectAccessible } from './axe';

/** The FSSAI food-type mark (moved to the UI kit for the kitchen ticket, CQ-20). */
describe('VegMark', () => {
  it('veg is a named dot in the success token', async () => {
    render(VegMark, { props: { veg: true } });
    const img = screen.getByRole('img', { name: 'Veg' });
    expect(img).toHaveClass('text-success');
    expect(img.querySelector('circle')).not.toBeNull();
    await expectAccessible();
  });

  it('non-veg is a named triangle in the destructive token', async () => {
    render(VegMark, { props: { veg: false } });
    const img = screen.getByRole('img', { name: 'Non-veg' });
    expect(img).toHaveClass('text-destructive');
    expect(img.querySelector('path')).not.toBeNull();
    await expectAccessible();
  });

  it('draws nothing for an unmarked item', () => {
    const { container } = render(VegMark, { props: { veg: null } });
    expect(container.querySelector('svg')).toBeNull();
  });
});
