import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';

const config = { marketingUrl: 'https://example.in', marketingUrlSet: true };
vi.mock('./env', () => ({ serverConfig: () => config }));

const { GET: terms } = await import('../../routes/(public)/terms/+server');
const { GET: privacy } = await import('../../routes/(public)/privacy/+server');

function caught(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a redirect');
}

describe('legal pages redirect to the marketing site (MKT-WEB-1)', () => {
  it.each([
    ['/terms', terms],
    ['/privacy', privacy],
  ])('%s is a 308 to the marketing origin', (path, handler) => {
    config.marketingUrlSet = true;
    const error = caught(() => handler({ url: new URL(`http://app.test${path}?ref=signup`) } as never));
    expect(isRedirect(error)).toBe(true);
    expect(error).toMatchObject({ status: 308, location: `https://example.in${path}?ref=signup` });
  });

  it('is only a temporary 307 while the marketing origin is the built-in fallback', () => {
    config.marketingUrlSet = false;
    const error = caught(() => terms({ url: new URL('http://app.test/terms') } as never));
    expect(error).toMatchObject({ status: 307, location: 'https://example.in/terms' });
  });
});
