import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import BrandIcon from '../src/icons/BrandIcon.svelte';
import { BRAND_ICONS } from '../src/icons/brand';
import { expectAccessible } from './axe';

/** Brand marks for the guest pages' social links (GC2): a sprite, monochrome. */
describe('BrandIcon', () => {
  it('is decorative by default and points into the sprite', async () => {
    const { container } = render(BrandIcon, { props: { name: 'instagram' } });
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg?.querySelector('use')?.getAttribute('href')).toMatch(/brand-icons.*\.svg(\?no-inline)?#instagram$/);
    await expectAccessible();
  });

  it('is a named image with a label', async () => {
    render(BrandIcon, { props: { name: 'x', label: 'X', size: 24 } });
    const img = screen.getByRole('img', { name: 'X' });
    expect(img).toHaveAttribute('width', '24');
    await expectAccessible();
  });

  it('the sprite has every mark, in currentColor only', () => {
    const sprite = readFileSync(resolve(__dirname, '../src/icons/brand-icons.svg'), 'utf8');
    for (const name of BRAND_ICONS) expect(sprite).toContain(`<symbol id="${name}"`);
    const fills = [...sprite.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(fills)).toEqual(new Set(['currentColor']));
  });
});
