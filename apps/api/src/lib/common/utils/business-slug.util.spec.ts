import { RESERVED_BUSINESS_SLUGS } from '@ocopus/domain';
import {
  FALLBACK_SLUG_BASE,
  businessSlugBase,
  generateBusinessSlug,
} from './business-slug.util';

/** Business slugs (consumer-pages-plan v2 §5.3): free, never a guest page word, never empty. */
function lookup(taken: string[] = []) {
  const findUnique = jest.fn(({ where }: { where: { slug: string } }) =>
    Promise.resolve(taken.includes(where.slug) ? { id: 'x' } : null),
  );
  return { restaurant: { findUnique }, findUnique };
}

describe('generateBusinessSlug', () => {
  it('slugs the name, then counts past taken ones', async () => {
    expect(await generateBusinessSlug(lookup(), 'Apla Adda!')).toBe(
      'apla-adda',
    );
    expect(
      await generateBusinessSlug(
        lookup(['apla-adda', 'apla-adda-1']),
        'Apla Adda',
      ),
    ).toBe('apla-adda-2');
  });

  it.each(['Account', 'TRACK', 'Admin', 'Luna', 'hub'])(
    'never hands out a reserved slug: %s gets a suffix',
    async (name) => {
      const slug = await generateBusinessSlug(lookup(), name);
      expect(slug).toBe(`${name.toLowerCase()}-1`);
      expect(RESERVED_BUSINESS_SLUGS).not.toContain(slug);
    },
  );

  it('does not query a reserved slug at all', async () => {
    const l = lookup();
    await generateBusinessSlug(l, 'account');
    expect(l.findUnique.mock.calls.map((c) => c[0].where.slug)).toEqual([
      'account-1',
    ]);
  });

  it('a name with no Latin letters or digits gets the fallback base, never empty', async () => {
    expect(businessSlugBase('अपला अड्डा')).toBe('');
    expect(await generateBusinessSlug(lookup(), 'अपला अड्डा')).toBe(
      FALLBACK_SLUG_BASE,
    );
    expect(
      await generateBusinessSlug(lookup([FALLBACK_SLUG_BASE]), '!!!'),
    ).toBe(`${FALLBACK_SLUG_BASE}-1`);
  });
});
