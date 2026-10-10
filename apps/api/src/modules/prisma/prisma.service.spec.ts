import { PrismaService, resolvePoolMax } from './prisma.service';

/**
 * The tenant-isolation guard rail is wired by returning an extended client from
 * the PrismaService constructor. That only works if the extended client still
 * exposes the surface NestJS + the app rely on: the model delegates, the
 * transaction/raw APIs, and the lifecycle hooks. These checks catch a broken
 * swap without needing a live database (no $connect is called here).
 */
describe('PrismaService — tenant extension wiring', () => {
  const svc = new PrismaService();

  it('preserves NestJS lifecycle hooks on the extended client', () => {
    expect(typeof (svc as any).onModuleInit).toBe('function');
    expect(typeof (svc as any).onModuleDestroy).toBe('function');
  });

  it('preserves the PrismaClient API surface used across the app', () => {
    expect(typeof svc.$transaction).toBe('function');
    expect(typeof svc.$connect).toBe('function');
    expect(typeof svc.$disconnect).toBe('function');
    expect(typeof (svc as any).$queryRawUnsafe).toBe('function');
  });

  it('exposes the tenant-scoped model delegates', () => {
    for (const model of [
      'order',
      'payment',
      'inventoryItem',
      'customer',
    ] as const) {
      expect((svc as any)[model]).toBeDefined();
      expect(typeof (svc as any)[model].findMany).toBe('function');
    }
  });
});

describe('resolvePoolMax', () => {
  it('defaults to 20 and accepts a positive integer from DATABASE_POOL_MAX', () => {
    expect(resolvePoolMax(undefined)).toBe(20);
    expect(resolvePoolMax('')).toBe(20);
    expect(resolvePoolMax('8')).toBe(8);
    expect(resolvePoolMax('0')).toBe(20);
    expect(resolvePoolMax('-3')).toBe(20);
    expect(resolvePoolMax('4.5')).toBe(20);
    expect(resolvePoolMax('lots')).toBe(20);
  });
});
