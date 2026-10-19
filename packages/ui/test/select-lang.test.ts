import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/svelte';
import Select from '../src/select/Select.svelte';
import { expectAccessible } from './axe';

describe('Select: options in another language (WCAG 3.1.2)', () => {
  const options = [
    { value: 'en', label: 'English', lang: 'en' },
    { value: 'hi', label: 'हिन्दी', lang: 'hi' },
    { value: 'mr', label: 'मराठी', lang: 'mr' },
  ];

  it('marks the chosen value with its own lang', () => {
    const { container } = render(Select, { props: { options, value: 'mr' } });
    const value = container.querySelector('[id$="-value"]');
    expect(value).toHaveTextContent('मराठी');
    expect(value).toHaveAttribute('lang', 'mr');
  });

  it('adds no lang when the option has none', () => {
    const { container } = render(Select, {
      props: { options: [{ value: 'a', label: 'Karnataka' }], value: 'a' },
    });
    expect(container.querySelector('[id$="-value"]')).not.toHaveAttribute('lang');
  });

  it('has no axe violations', async () => {
    const { container } = render(Select, { props: { options, value: 'hi', 'aria-label': 'Language' } });
    await expectAccessible(container);
  });
});
