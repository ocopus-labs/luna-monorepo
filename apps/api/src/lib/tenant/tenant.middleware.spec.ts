import {
  extractBusinessId,
  TenantContextMiddleware,
} from './tenant.middleware';
import { TenantContext } from './tenant-context';

describe('extractBusinessId', () => {
  it('reads the id from a tenant-scoped API path', () => {
    expect(extractBusinessId('/api/business/biz-123/orders')).toBe('biz-123');
  });

  it('reads the id when a query string is present', () => {
    expect(extractBusinessId('/api/business/biz-9/payments?status=paid')).toBe(
      'biz-9',
    );
  });

  it('url-decodes the id', () => {
    expect(extractBusinessId('/api/business/biz%20a/menu')).toBe('biz a');
  });

  it('returns undefined for non-tenant paths', () => {
    expect(extractBusinessId('/api/admin/restaurants')).toBeUndefined();
    expect(extractBusinessId('/api/auth/session')).toBeUndefined();
    expect(extractBusinessId('/webhook/stripe')).toBeUndefined();
  });
});

describe('TenantContextMiddleware', () => {
  const mw = new TenantContextMiddleware();

  it('opens a tenant scope for a business route and calls next inside it', () => {
    let seen: string | undefined;
    const next = () => {
      seen = TenantContext.getRestaurantId();
    };
    mw.use(
      { originalUrl: '/api/business/biz-1/orders' } as any,
      {} as any,
      next,
    );
    expect(seen).toBe('biz-1');
    // Scope is not leaked after the request.
    expect(TenantContext.getRestaurantId()).toBeUndefined();
  });

  it('calls next with no scope for non-tenant routes', () => {
    let scoped = true;
    const next = () => {
      scoped = TenantContext.getRestaurantId() !== undefined;
    };
    mw.use({ originalUrl: '/api/admin/restaurants' } as any, {} as any, next);
    expect(scoped).toBe(false);
  });
});
