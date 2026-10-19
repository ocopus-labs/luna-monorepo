import { describe, expect, it } from 'vitest';
import { GUEST_LANGUAGES } from '@ocopus/domain/browser';
import { LUNA_LOCALES } from '@ocopus/i18n';
import { adoptGuestLocale } from './guest-locale';
import { GUEST_LOCALE_COOKIE } from '$lib/i18n/keys';

/** i18n PR 4: a guest page's language on the server. */

function event(opts: { url?: string; cookie?: string; acceptLanguage?: string } = {}) {
  const set: { name: string; value: string; opts: Record<string, unknown> }[] = [];
  const jar = new Map<string, string>(opts.cookie ? [[GUEST_LOCALE_COOKIE, opts.cookie]] : []);
  return {
    url: new URL(opts.url ?? 'https://guest.example.in/rasoi'),
    cookies: {
      get: (name: string) => jar.get(name),
      set: (name: string, value: string, o: Record<string, unknown>) =>
        set.push({ name, value, opts: o }),
    },
    request: new Request('https://guest.example.in/rasoi', {
      headers: opts.acceptLanguage ? { 'accept-language': opts.acceptLanguage } : {},
    }),
    locals: {} as App.Locals,
    set,
  };
}

const all = { offered: ['en', 'hi', 'mr'] as const, default: 'en' as const };

describe('adoptGuestLocale', () => {
  it('the guest languages are the launch UI languages', () => {
    expect([...GUEST_LANGUAGES]).toEqual([...LUNA_LOCALES]);
  });

  it('follows the browser among the offered languages and paints <html lang>', () => {
    const e = event({ acceptLanguage: 'mr-IN,mr;q=0.9,en;q=0.8' });
    expect(adoptGuestLocale(e as never, { offered: [...all.offered], default: 'en' })).toEqual({
      guestLocale: 'mr',
      guestLanguages: ['en', 'hi', 'mr'],
    });
    expect(e.locals.locale).toBe('mr');
    expect(e.set).toEqual([]);
  });

  it('never serves a language the business does not offer', () => {
    const e = event({ acceptLanguage: 'mr', cookie: 'mr', url: 'https://g.example.in/x?lang=mr' });
    const out = adoptGuestLocale(e as never, { offered: ['en', 'hi'], default: 'hi' });
    expect(out.guestLocale).toBe('hi');
    expect(out.guestLanguages).toEqual(['en', 'hi']);
    expect(e.set).toEqual([]);
  });

  it('a ?lang= link wins and is remembered (Lax, a year, Secure on https)', () => {
    const e = event({ url: 'https://g.example.in/x?lang=hi', cookie: 'mr', acceptLanguage: 'mr' });
    expect(
      adoptGuestLocale(e as never, { offered: [...all.offered], default: 'en' }).guestLocale,
    ).toBe('hi');
    expect(e.set).toEqual([
      {
        name: GUEST_LOCALE_COOKIE,
        value: 'hi',
        opts: expect.objectContaining({
          path: '/',
          sameSite: 'lax',
          secure: true,
          httpOnly: false,
        }),
      },
    ]);
  });

  it("the guest's earlier pick beats the browser; the default beats an unknown browser", () => {
    expect(
      adoptGuestLocale(event({ cookie: 'hi', acceptLanguage: 'mr' }) as never, {
        ...all,
        offered: [...all.offered],
      }).guestLocale,
    ).toBe('hi');
    expect(
      adoptGuestLocale(event({ acceptLanguage: 'fr-FR' }) as never, {
        offered: ['en', 'mr'],
        default: 'mr',
      }).guestLocale,
    ).toBe('mr');
  });

  it('an unknown store follows the guest among every launch language', () => {
    const out = adoptGuestLocale(event({ acceptLanguage: 'hi' }) as never, null);
    expect(out).toEqual({ guestLocale: 'hi', guestLanguages: ['en', 'hi', 'mr'] });
  });
});
