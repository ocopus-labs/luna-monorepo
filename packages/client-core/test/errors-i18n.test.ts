import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@ocopus/domain';
import { overwriteGetLocale } from '@ocopus/i18n/runtime';
import {
  ApiError,
  ERROR_HANDLERS,
  STATUS_SENTENCES,
  loadErrorMessages,
  toPresentedError,
} from '../src';
import { ERROR_MESSAGES, NAMED_ERROR_MESSAGES } from '../src/errors/error-messages';

/**
 * Error codes in the UI language (i18n-plan §3.4, PR 2 acceptance): every
 * code the API can send (outside socket acks) has an `err_` sentence, and
 * `toPresentedError` picks handler copy → the code's sentence (named from
 * `details` when it can) → the server's English → a status sentence.
 */
type Ui = 'en' | 'hi' | 'mr';
const setUi = (locale: Ui) => overwriteGetLocale(() => locale);
afterEach(() => setUi('en'));
beforeAll(() => loadErrorMessages());

const catalogue = (locale: Ui): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../../i18n/messages/${locale}.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;

const userFacing = Object.entries(ERROR_CODES)
  .filter(([, info]) => info.area !== 'socket')
  .map(([code]) => code);

describe('err_ catalogue', () => {
  it('every ERROR_CODES entry outside socket has words, in en, hi and mr', () => {
    const missing = userFacing.filter((code) => !(code in ERROR_MESSAGES));
    expect(missing).toEqual([]);
    for (const locale of ['en', 'hi', 'mr'] as const) {
      const messages = catalogue(locale);
      const absent = userFacing.filter((code) => !(`err_${code.toLowerCase()}` in messages));
      expect(absent, locale).toEqual([]);
    }
  });

  it('no sentence for a code the registry no longer has', () => {
    const known = new Set(Object.keys(ERROR_CODES));
    expect(Object.keys(ERROR_MESSAGES).filter((c) => !known.has(c))).toEqual([]);
    expect(Object.keys(NAMED_ERROR_MESSAGES).filter((c) => !known.has(c))).toEqual([]);
  });

  it('handler copy is the code sentence, so English reads as before', () => {
    for (const [code, handler] of Object.entries(ERROR_HANDLERS)) {
      const message = (handler as { message?: unknown }).message;
      if (typeof message === 'function') {
        const words = ERROR_MESSAGES[code as keyof typeof ERROR_MESSAGES];
        expect(message(), code).toBe(words?.());
      } else {
        expect(message, code).toBeUndefined();
      }
    }
  });
});

describe('toPresentedError in the UI language', () => {
  const outOfStock = (details?: Record<string, unknown>) =>
    new ApiError({
      status: 409,
      code: 'ITEM_OUT_OF_STOCK',
      message: 'Paneer Tikka is out of stock.',
      ...(details ? { details } : {}),
    });

  it('English keeps the server text (it names the item)', () => {
    expect(toPresentedError(outOfStock()).message).toBe('Paneer Tikka is out of stock.');
  });

  it.each<Ui>(['hi', 'mr'])('%s: the code sentence, never the English server text', (ui) => {
    setUi(ui);
    const message = toPresentedError(outOfStock()).message;
    expect(message).not.toBe('Paneer Tikka is out of stock.');
    expect(message).toMatch(/[ऀ-ॿ]/);
  });

  it.each<Ui>(['hi', 'mr'])('%s: names the item when details carry it', (ui) => {
    setUi(ui);
    const message = toPresentedError(outOfStock({ item: 'Paneer Tikka' })).message;
    expect(message).toContain('Paneer Tikka');
    expect(message).toMatch(/[ऀ-ॿ]/);
  });

  it('a details value that is missing or empty falls back to the generic sentence', () => {
    setUi('hi');
    const generic = toPresentedError(outOfStock()).message;
    expect(toPresentedError(outOfStock({ item: '' })).message).toBe(generic);
    expect(toPresentedError(outOfStock({ item: { nested: true } })).message).toBe(generic);
  });

  it('handler copy is translated', () => {
    const err = new ApiError({ status: 409, code: 'TEAM_SELF_EDIT', message: 'x' });
    expect(toPresentedError(err).message).toBe("You can't change your own role or access");
    setUi('mr');
    expect(toPresentedError(err).message).toMatch(/[ऀ-ॿ]/);
  });

  it('an unknown code outside English gets a status sentence, never the code', () => {
    setUi('hi');
    const err = new ApiError({ status: 400, code: 'SOMETHING_NEW', message: 'Raw English' });
    const message = toPresentedError(err).message;
    expect(message).toBe(STATUS_SENTENCES.failed);
    expect(message).not.toContain('SOMETHING_NEW');
  });

  it('a codeless 4xx shows the server text (validation) in any language', () => {
    setUi('mr');
    const err = new ApiError({ status: 400, message: 'name must be shorter than 80 characters' });
    expect(toPresentedError(err).message).toBe('name must be shorter than 80 characters');
  });

  it('status sentences follow the language', () => {
    const english = STATUS_SENTENCES.network;
    setUi('hi');
    expect(STATUS_SENTENCES.network).not.toBe(english);
    expect(toPresentedError(new Error('offline')).message).toBe(STATUS_SENTENCES.network);
  });
});
