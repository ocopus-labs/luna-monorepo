import { fireEvent, render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import Cell from '../src/page/Cell.svelte';
import FormFooter from '../src/page/FormFooter.svelte';
import TableScrollFixture from './fixtures/TableScrollFixture.svelte';

/** jsdom has no layout: give the scroll box the sizes a 390 px phone would. */
function size(el: HTMLElement, scrollWidth: number, clientWidth: number, scrollLeft: number) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
  Object.defineProperty(el, 'scrollLeft', { configurable: true, value: scrollLeft });
}

describe('CQ-19 phone layout', () => {
  it('a table wider than its box fades the side that has more columns', async () => {
    const { container } = render(TableScrollFixture);
    const box = container.querySelector('table')!.parentElement!;
    expect(box.dataset.scrollMore).toBeUndefined();

    size(box, 600, 300, 0);
    await fireEvent.scroll(box);
    expect(box.dataset.scrollMore).toBe('right');

    size(box, 600, 300, 150);
    await fireEvent.scroll(box);
    expect(box.dataset.scrollMore).toBe('left right');

    size(box, 600, 300, 300);
    await fireEvent.scroll(box);
    expect(box.dataset.scrollMore).toBe('left');

    size(box, 300, 300, 0);
    await fireEvent.scroll(box);
    expect(box.dataset.scrollMore).toBeUndefined();
  });

  it('a dirty FormFooter sticks above the shell bottom nav, a saved one does not stick', () => {
    const dirty = render(FormFooter, { props: { changes: 1 } });
    const bar = dirty.container.querySelector<HTMLElement>('[data-slot=form-footer]')!;
    expect(bar.className).toContain('sticky');
    expect(bar.className).toContain('bottom-[var(--shell-bottom-inset,0px)]');
    dirty.unmount();
    const saved = render(FormFooter, { props: { changes: 0 } });
    expect(saved.container.querySelector('[data-slot=form-footer]')!.className).not.toContain(
      'sticky',
    );
  });

  it('a wrapping text cell may wrap; figures and default cells never do', () => {
    const wrapped = render(Cell, { props: { value: 'Mehta Fashions Satellite', wrap: true } });
    expect(wrapped.getByText('Mehta Fashions Satellite').className).not.toContain('whitespace-nowrap');
    wrapped.unmount();
    const plain = render(Cell, { props: { value: 'Mehta Fashions Satellite' } });
    expect(plain.getByText('Mehta Fashions Satellite').className).toContain('whitespace-nowrap');
    plain.unmount();
    const figure = render(Cell, { props: { amount: 4148, currency: 'INR', wrap: true } });
    expect(figure.container.querySelector('.tabular-nums')!.className).toContain('whitespace-nowrap');
  });
});
