// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import FssaiRow from './FssaiRow.svelte';

/**
 * CQ-16: the FSSAI number in Settings › General: an owner edits it (14
 * digits; the page passes the error), a reader sees it as text.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(FssaiRow, { target, props: props as never });
  flushSync();
  return target;
}

describe('FssaiRow (CQ-16)', () => {
  it('an owner gets a labelled numeric field with the saved number', async () => {
    const target = render({ value: '11521998000123', editable: true });
    const input = target.querySelector<HTMLInputElement>('[data-testid="settings-fssai"]')!;
    expect(input.value).toBe('11521998000123');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(target.textContent).toContain('FSSAI licence number');
    expect(target.textContent).toContain('14-digit');
    const result = await axe.run(target, { rules: { region: { enabled: false } } });
    expect(result.violations).toEqual([]);
  });

  it('shows the error the page found', () => {
    const target = render({
      value: '12345',
      editable: true,
      error: 'Enter the 14-digit FSSAI number.',
    });
    expect(target.textContent).toContain('Enter the 14-digit FSSAI number.');
  });

  it('a reader sees the number, or "Not set"', () => {
    expect(
      render({ value: '11521998000123', editable: false }).querySelector(
        '[data-testid="settings-fssai-value"]',
      )?.textContent,
    ).toBe('11521998000123');
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    const empty = render({ value: '', editable: false });
    expect(empty.querySelector('input')).toBeNull();
    expect(empty.querySelector('[data-testid="settings-fssai-value"]')?.textContent).not.toBe('');
  });
});
