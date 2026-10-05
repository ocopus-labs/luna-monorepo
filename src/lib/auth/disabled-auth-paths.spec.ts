import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { DISABLED_AUTH_PATHS } from './disabled-auth-paths';

/**
 * R2-L2: every HTTP endpoint the Better Auth admin plugin registers is
 * disabled, so `/api/v1/admin/users/:id/ban` (sessions revoked, caches
 * invalidated, audited) is the only ban path. Read from the installed plugin
 * so an upgrade that adds an endpoint fails here instead of shipping it.
 */
describe('DISABLED_AUTH_PATHS', () => {
  const pluginDir = join(
    require.resolve('better-auth'),
    '..',
    'plugins',
    'admin',
  );

  const pluginPaths = new Set(
    readdirSync(pluginDir)
      .filter((f) => f.endsWith('.mjs'))
      .flatMap((f) =>
        [
          ...readFileSync(join(pluginDir, f), 'utf8').matchAll(
            /"(\/admin\/[a-z-]+)"/g,
          ),
        ].map((m) => m[1]),
      ),
  );

  it('finds the plugin endpoints to compare against', () => {
    expect(pluginPaths.has('/admin/ban-user')).toBe(true);
  });

  it('disables every admin plugin endpoint', () => {
    const missing = [...pluginPaths].filter(
      (p) => !DISABLED_AUTH_PATHS.includes(p),
    );
    expect(missing).toEqual([]);
  });
});
