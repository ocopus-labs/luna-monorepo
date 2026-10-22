import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { tick } from 'svelte';
import { describe, expect, it } from 'vitest';
import RatingHarness from './fixtures/RatingHarness.svelte';
import { expectAccessible } from './axe';

const values = () => screen.getByTestId('values').textContent?.split('|') ?? [];

describe('StarRating, Stars, ThumbsToggle (CX9)', () => {
  it('names every star and the group, with no serious axe violations', async () => {
    render(RatingHarness);
    await tick();
    const group = screen.getByRole('radiogroup', { name: 'How was your visit?' });
    expect(group).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    expect(screen.getByRole('radio', { name: '4 of 5 stars' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '4 of 5 stars' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Paneer tikka' })).toBeInTheDocument();
    await expectAccessible();
  });

  it('choosing a star sets the value; arrow keys move it', async () => {
    const user = userEvent.setup();
    render(RatingHarness);
    await user.click(screen.getByRole('radio', { name: '2 of 5 stars' }));
    expect(values()[0]).toBe('2');
    expect(screen.getByRole('radio', { name: '2 of 5 stars' })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowRight}');
    expect(values()[0]).toBe('3');
  });

  it('thumbs toggle on, switch, and clear on a second tap', async () => {
    const user = userEvent.setup();
    render(RatingHarness);
    const up = screen.getByRole('button', { name: 'Liked it' });
    const down = screen.getByRole('button', { name: 'Didn’t like it' });
    expect(up).toHaveAttribute('aria-pressed', 'false');
    await user.click(up);
    expect(values()[1]).toBe('up');
    expect(up).toHaveAttribute('aria-pressed', 'true');
    await user.click(down);
    expect(values()[1]).toBe('down');
    expect(up).toHaveAttribute('aria-pressed', 'false');
    await user.click(down);
    expect(values()[1]).toBe('none');
  });
});
