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
import { NOT_BUSINESS_SCOPED_KEY } from 'src/lib/common/decorators/not-business-scoped.decorator';

/**
 * H1: the legacy `/users/users*` admin group and `/users/permissions/check`
 * are gone. They took `businessId` from the body with no membership check and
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

/**
 * FND-2: `DELETE me/consents/assistant/:businessId` is the route; the old
 * `:restaurantId` template stays as a documented alias. Express matches both
 * the same way, so the new one must be registered first (declaration order),
 * and both must keep the membership guard out (`@NotBusinessScoped`) so a
 * former member can still withdraw.
 */
describe('AuthController — assistant consent withdrawal (FND-2)', () => {
  const handlers = Object.getOwnPropertyNames(AuthController.prototype).filter(
    (name) => name !== 'constructor',
  );
  const pathOf = (name: string): unknown =>
    Reflect.getMetadata(
      PATH_METADATA,
      (AuthController.prototype as unknown as Record<string, object>)[name],
    );

  it('declares the businessId route before the deprecated alias', () => {
    const fresh = handlers.indexOf('withdrawAssistantConsentForBusiness');
    const alias = handlers.indexOf('withdrawAssistantConsent');
    expect(pathOf('withdrawAssistantConsentForBusiness')).toBe(
      'me/consents/assistant/:businessId',
    );
    expect(pathOf('withdrawAssistantConsent')).toBe(
      'me/consents/assistant/:restaurantId',
    );
    expect(fresh).toBeGreaterThanOrEqual(0);
    expect(fresh).toBeLessThan(alias);
  });

  it('keeps the membership guard out of both', () => {
    for (const name of [
      'withdrawAssistantConsentForBusiness',
      'withdrawAssistantConsent',
    ]) {
      expect(
        Reflect.getMetadata(
          NOT_BUSINESS_SCOPED_KEY,
          (AuthController.prototype as unknown as Record<string, object>)[name],
        ),
      ).toBe(true);
    }
  });
});
