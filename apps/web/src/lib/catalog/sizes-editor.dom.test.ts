// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import SizesHarness from './test/SizesHarness.svelte';

/**
 * CQ-1: "Price for each size". Half 230 / Full 380 is stored as the item's
 * price 230 with Half +0 and Full +150; a stored item opens showing full
 * prices without its draft changing; a typed minus is kept and called out;
 * removing the base size makes the cheapest left the base.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

const half = () => ({ name: 'Half', price: '0', isDefault: false });
const full = () => ({ name: 'Full', price: '0', isDefault: false });

function open(props: Record<string, unknown>) {
  app = mount(SizesHarness, { target: document.body, props });
  flushSync();
}

/** Row n's price field: "Sizes n price" (each size), "Sizes n extra price" (off). */
const priceBox = (n: number, kind = 'price') =>
  document.getElementById(labelFor(`Sizes ${n} ${kind}`)) as HTMLInputElement;

function labelFor(text: string): string {
  const label = [...document.querySelectorAll('label')].find((l) => l.textContent?.trim() === text);
  if (!label) throw new Error(`no label "${text}"`);
  return label.htmlFor;
}

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

const draft = () =>
  JSON.parse(document.querySelector('[data-testid="draft"]')!.textContent!) as {
    price: string;
    prices: string[];
  };

describe('SizesEditor (CQ-1)', () => {
  it('stores Half 230 / Full 380 as base 230, Half +0, Full +150', async () => {
    open({ price: '', sizes: [half(), full()] });
    type(priceBox(1), '230');
    type(priceBox(2), '380');
    expect(draft()).toEqual({ price: '230.00', prices: ['0.00', '150.00'] });
    expect(priceBox(1).value).toBe('230');
    expect(priceBox(2).value).toBe('380');
    const results = await axe.run(document.body, { rules: { region: { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  it('a cheaper size typed later becomes the base, to the paise', () => {
    open({ price: '380', sizes: [{ ...full(), price: '0' }, half()] });
    type(priceBox(2), '229.50');
    expect(draft()).toEqual({ price: '229.50', prices: ['150.50', '0.00'] });
    expect(priceBox(1).value).toBe('380.00');
  });

  it('opens a stored item at full prices without changing its draft', () => {
    open({ price: '230', sizes: [half(), { ...full(), price: '150' }] });
    expect(priceBox(1).value).toBe('230.00');
    expect(priceBox(2).value).toBe('380.00');
    expect(draft()).toEqual({ price: '230', prices: ['0', '150'] });
  });

  it('keeps a typed minus, says it cannot be below 0, and leaves it for the form to refuse', () => {
    open({ price: '230', sizes: [half(), { ...full(), price: '150' }] });
    type(priceBox(1), '-150');
    expect(priceBox(1).value).toBe('-150');
    expect(priceBox(1).getAttribute('aria-invalid')).toBe('true');
    expect(document.body.textContent).toContain("Can't be below 0");
    expect(draft().prices[0]).toBe('-150');
  });

  it('removing the base size makes the cheapest size left the base', () => {
    open({
      price: '100',
      sizes: [
        { ...half(), name: 'Small' },
        { ...full(), name: 'Medium', price: '20' },
        { ...full(), name: 'Large', price: '50' },
      ],
    });
    document.querySelector<HTMLButtonElement>('button[aria-label="Remove Small"]')!.click();
    flushSync();
    expect(draft()).toEqual({ price: '120.00', prices: ['0.00', '30.00'] });
  });

  it('off: the list takes extras, as stored', () => {
    open({ price: '230', sizes: [half(), { ...full(), price: '150' }], eachSize: false });
    expect(document.body.textContent).toContain('Extra price');
    expect(priceBox(2, 'extra price').value).toBe('150');
    type(priceBox(2, 'extra price'), '160');
    expect(draft()).toEqual({ price: '230', prices: ['0', '160'] });
  });
});
