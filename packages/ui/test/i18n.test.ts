import { render, screen } from '@testing-library/svelte';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import { afterEach, describe, expect, it } from 'vitest';
import ErrorState from '../src/error-state/ErrorState.svelte';
import PasswordInput from '../src/password-input/PasswordInput.svelte';
import RadioGroup from '../src/radio-group/RadioGroup.svelte';
import SegmentedControl from '../src/segmented-control/SegmentedControl.svelte';
import ConnectionIndicator from '../src/connection-indicator/ConnectionIndicator.svelte';

/**
 * The built-in words (i18n PR 1): English by default, the UI language when
 * set, and a caller's own label always wins.
 */
afterEach(() => overwriteGetLocale(() => 'en'));

describe('@ocopus/ui built-ins in the UI language', () => {
  it('English defaults stay as they were', () => {
    render(ErrorState, { message: 'Down', onRetry: () => {} });
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText("Couldn't load this")).toBeInTheDocument();
  });

  it('Hindi and Marathi defaults', () => {
    overwriteGetLocale(() => 'hi');
    render(ErrorState, { message: 'Down', onRetry: () => {} });
    expect(screen.getByRole('button', { name: 'फिर से कोशिश करें' })).toBeInTheDocument();
    render(PasswordInput, { value: '' });
    expect(screen.getByRole('button', { name: 'पासवर्ड दिखाएँ' })).toBeInTheDocument();
    overwriteGetLocale(() => 'mr');
    render(ConnectionIndicator, { state: 'reconnecting', pollSeconds: 15 });
    expect(screen.getByRole('status')).toHaveTextContent(
      'पुन्हा कनेक्ट होत आहे · दर 15 सेकंदांनी अपडेट',
    );
  });

  it('a caller’s label wins over the default', () => {
    overwriteGetLocale(() => 'mr');
    render(ErrorState, { message: 'Down', onRetry: () => {}, retryLabel: 'Load again' });
    expect(screen.getByRole('button', { name: 'Load again' })).toBeInTheDocument();
  });
});

describe('per-option language (WCAG 3.1.2)', () => {
  const options = [
    { value: 'en', label: 'English', lang: 'en' },
    { value: 'hi', label: 'हिन्दी', lang: 'hi' },
  ];

  it('SegmentedControl marks each label with its own lang', () => {
    render(SegmentedControl, { options, value: 'en', 'aria-label': 'Language' });
    expect(screen.getByText('हिन्दी')).toHaveAttribute('lang', 'hi');
    expect(screen.getByRole('radio', { name: 'हिन्दी' })).toBeInTheDocument();
  });

  it('RadioGroup marks each label with its own lang', () => {
    render(RadioGroup, { options, value: 'en', 'aria-label': 'Language' });
    expect(screen.getByText('हिन्दी')).toHaveAttribute('lang', 'hi');
  });

  it('options without lang render as before', () => {
    render(SegmentedControl, {
      options: [{ value: 'a', label: 'Alpha' }],
      value: 'a',
      'aria-label': 'Plain',
    });
    expect(screen.getByText('Alpha')).not.toHaveAttribute('lang');
  });
});
