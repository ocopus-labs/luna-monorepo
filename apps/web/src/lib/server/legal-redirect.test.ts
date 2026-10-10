import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./env', () => ({
  serverConfig: () => ({ marketingUrl: 'https://example.in' }),
}));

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
    const error = caught(() => handler({} as never));
    expect(isRedirect(error)).toBe(true);
    expect(error).toMatchObject({ status: 308, location: `https://example.in${path}` });
  });
});
