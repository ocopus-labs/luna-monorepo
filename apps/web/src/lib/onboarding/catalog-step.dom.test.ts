// @vitest-environment jsdom
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { m } from '@ocopus/i18n/messages';

vi.hoisted(() => {
  // @ocopus/print's encoder reads ImageData at import; jsdom has none.
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));

const { default: CatalogStep } = await import('./steps/CatalogStep.svelte');

/**
 * CQ-13 (A-11, V-7, R-11): the catalog step on resume reads the server's
 * count (not what this visit added), and the CSV box says which columns it
 * doesn't read, with its Import button under the box.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(catalog: { items: number; categories: number } | null, type = 'cafe') {
  const wizard = {
    // AED: no starter library, so the step opens on templates.
    business: { id: 'b1', type, slug: 'brew', currency: 'AED', subType: null },
    server: {},
    catalog,
    complete: vi.fn().mockResolvedValue(undefined),
    refreshCatalog: vi.fn().mockResolvedValue(true),
  };
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(CatalogStep, { target, props: { wizard: wizard as never, canWrite: true } });
  flushSync();
  return { target, wizard, step: app as unknown as { submit: () => Promise<void> } };
}

async function pickCsv(target: HTMLElement, text: string) {
  const csv = [...target.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) =>
    el.textContent?.includes(m.onboarding_cat_mode_csv()),
  );
  csv!.click();
  flushSync();
  await tick();
  const box = target.querySelector('textarea')!;
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
  await tick();
}

describe('CatalogStep on resume (CQ-13, A-11)', () => {
  it('a business with items from an earlier visit continues, with the server summary', async () => {
    const { target, wizard, step } = render({ items: 12, categories: 3 });
    expect(target.querySelector('[data-testid="catalog-done"]')?.textContent).toContain(
      '12 items in 3 categories',
    );
    await step.submit();
    flushSync();
    expect(target.textContent).not.toContain('Add at least one item');
    expect(wizard.complete).toHaveBeenCalledWith('12 items in 3 categories');
  });

  it('with nothing on the server and nothing added, it asks for an item', async () => {
    const { target, wizard, step } = render({ items: 0, categories: 0 });
    expect(target.querySelector('[data-testid="catalog-done"]')).toBeNull();
    await step.submit();
    flushSync();
    expect(target.textContent).toContain('Add at least one item');
    expect(wizard.complete).not.toHaveBeenCalled();
  });
});

describe('CatalogStep CSV (CQ-13, V-7, R-11)', () => {
  it('names the columns it would drop and links to the full import', async () => {
    const { target } = render({ items: 0, categories: 0 }, 'retail');
    await pickCsv(target, 'name,price,category,hsn,size,colour\nKurta,999,Men,6109,M,Blue');
    const unread = target.querySelector('[data-testid="csv-unread"]');
    expect(unread?.textContent).toContain('hsn, size, colour');
    expect(unread?.querySelector('a')?.getAttribute('href')).toBe(
      '/retail/brew/settings/import?kind=items',
    );
    // A shop's CSV option points at the full import before anything is pasted.
    const full = [...target.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Open the full import'),
    );
    expect(full?.getAttribute('href')).toBe('/retail/brew/settings/import?kind=items');
  });

  it('puts "Import N items" right under the box, before the preview table', async () => {
    const { target } = render({ items: 0, categories: 0 });
    await pickCsv(target, 'Tea,20,Drinks\nCoffee,40,Drinks');
    const button = target.querySelector('[data-testid="csv-import"]')!;
    expect(button.textContent).toContain('Import 2 items');
    const table = target.querySelector('table')!;
    expect(button.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(target.querySelector('[data-testid="csv-unread"]')).toBeNull();
  });
});
