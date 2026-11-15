// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import TextTranslationFields from './TextTranslationFields.svelte';

/**
 * CQ-20 (V-36): the Hindi and Marathi boxes showed the English name as
 * their placeholder, so an empty box looked already translated. They say
 * which language goes there and that it is optional.
 */
let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

describe('TextTranslationFields (CQ-20)', () => {
  it('placeholders name the language, never the English text', () => {
    app = mount(TextTranslationFields, {
      target: document.body,
      props: { value: undefined, nameMax: 100, description: true },
    });
    flushSync();
    const hi = document.querySelector<HTMLElement>('[data-testid="translation-hi"]')!;
    const mr = document.querySelector<HTMLElement>('[data-testid="translation-mr"]')!;
    expect(hi.querySelector('input')!.placeholder).toBe('Hindi name (optional)');
    expect(hi.querySelector('textarea')!.placeholder).toBe('Hindi description (optional)');
    expect(mr.querySelector('input')!.placeholder).toBe('Marathi name (optional)');
    expect(mr.querySelector('textarea')!.placeholder).toBe('Marathi description (optional)');
    // Blank stays blank: nothing is pre-filled.
    expect(hi.querySelector('input')!.value).toBe('');
  });
});
