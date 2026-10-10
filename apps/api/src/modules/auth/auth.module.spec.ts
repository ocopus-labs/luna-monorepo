import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './auth.module';

/**
 * AppModule registers Better Auth's `AuthGuard` as a global guard itself, in a
 * fixed position of the guard chain. The library's module must not add a
 * second one: it would run the session lookup again on every authenticated
 * request (it did, until the flag moved to the right place).
 */
describe('AuthModule', () => {
  it('does not register a second global AuthGuard', () => {
    const imports: any[] = Reflect.getMetadata('imports', AuthModule) ?? [];
    const betterAuth = imports.find(
      (m) => m && typeof m === 'object' && 'module' in m && 'providers' in m,
    );
    expect(betterAuth).toBeDefined();
    const appGuards = (betterAuth.providers ?? []).filter(
      (p: any) => p && typeof p === 'object' && p.provide === APP_GUARD,
    );
    expect(appGuards).toHaveLength(0);
  });
});
