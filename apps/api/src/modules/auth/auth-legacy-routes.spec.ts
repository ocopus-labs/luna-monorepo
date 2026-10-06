jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    Session: noopDecorator,
    Roles: noopDecorator,
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Hook: noopDecorator,
    BeforeHook: noopDecorator,
    AfterHook: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));
jest.mock('./auth.service', () => ({ AuthService: class {} }));
jest.mock('./anonymization.service', () => ({
  AnonymizationService: class {},
}));
jest.mock('./data-export.service', () => ({ DataExportService: class {} }));
jest.mock('./consent.service', () => ({ ConsentService: class {} }));

import { PATH_METADATA } from '@nestjs/common/constants';
import { AuthController } from './auth.controller';

/**
 * H1: the legacy `/users/users*` admin group and `/users/permissions/check`
 * are gone. They took `restaurantId` from the body with no membership check and
 * were gated only on the platform `User.role`.
 */
describe('AuthController — legacy admin routes removed (H1)', () => {
  const routes = Object.getOwnPropertyNames(AuthController.prototype)
    // The constructor carries the controller's own prefix (`users`).
    .filter((name) => name !== 'constructor')
    // A handler can serve several paths (`@Get(['me', 'profile'])`).
    .flatMap((name) => {
      const handler = (
        AuthController.prototype as unknown as Record<string, unknown>
      )[name];
      return typeof handler === 'function'
        ? ([] as unknown[]).concat(Reflect.getMetadata(PATH_METADATA, handler))
        : [];
    })
    .filter((p): p is string => typeof p === 'string');

  it('exposes no users/* or permissions/check route', () => {
    expect(routes.some((p) => p.startsWith('users'))).toBe(false);
    expect(routes).not.toContain('permissions/check');
    // R2-L3: the platform-FRANCHISE_OWNER force-verify route is gone too.
    expect(routes).not.toContain('verify-email');
  });

  it('keeps the self-service routes', () => {
    expect(routes).toEqual(
      expect.arrayContaining(['profile', 'me', 'me/export']),
    );
  });
});
