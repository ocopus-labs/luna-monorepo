import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { MailController } from './mail.controller';

describe('MailController access', () => {
  // Better Auth's global AuthGuard enforces the 'ROLES' metadata set by its
  // @Roles decorator. Without it, any signed-in account could send arbitrary
  // email (including password-reset links) from the platform sender.
  it('is restricted to platform super-admins', () => {
    expect(Reflect.getMetadata('ROLES', MailController)).toEqual([
      USER_ROLES.SUPER_ADMIN,
    ]);
  });

  it('has no handler that opts out of auth', () => {
    const proto = MailController.prototype as unknown as Record<string, object>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') continue;
      expect(Reflect.getMetadata('PUBLIC', proto[name])).toBeUndefined();
    }
  });
});
