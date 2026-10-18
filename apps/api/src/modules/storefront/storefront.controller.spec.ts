import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { STOREFRONT_EDITOR_ROLES } from '@ocopus/domain';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { BUSINESS_FEATURE_KEY } from 'src/lib/common/decorators/require-business-feature.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { StorefrontSettingsController } from './storefront.controller';
import { UpdateStorefrontSettingsDto } from './dto/storefront-settings.dto';

/**
 * Who may reach Settings › Guest pages (GC1, decision Q2): owners and
 * managers, read and write. Asserted on the metadata the guard resolves
 * (`getAllAndOverride([handler, class])`, as `BusinessAccessGuard` does).
 */

const reflector = new Reflector();
const rolesFor = (method: keyof StorefrontSettingsController) =>
  reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
    StorefrontSettingsController.prototype[method],
    StorefrontSettingsController,
  ]);

const ALL_ROUTES = ['get', 'update', 'uploadCover'] as const;

describe('StorefrontSettingsController: role metadata', () => {
  it('ALL_ROUTES lists every handler', () => {
    const handlers = Object.getOwnPropertyNames(
      StorefrontSettingsController.prototype,
    ).filter((n) => n !== 'constructor');
    expect(handlers.sort()).toEqual([...ALL_ROUTES].sort());
  });

  it.each(ALL_ROUTES)('%s allows owners and managers only', (route) => {
    const roles = rolesFor(route) ?? [];
    expect(roles).toEqual([...STOREFRONT_EDITOR_ROLES]);
    expect(roles).toContain(USER_ROLES.MANAGER);
    expect(roles).toContain(USER_ROLES.RESTAURANT_OWNER);
    // STAFF and ACCOUNTANT get 403 from the guard.
    expect(roles).not.toContain(USER_ROLES.STAFF);
    expect(roles).not.toContain(USER_ROLES.ACCOUNTANT);
  });

  it('has no feature gate (every plan, decision Q1)', () => {
    for (const route of ALL_ROUTES) {
      expect(
        reflector.getAllAndOverride(BUSINESS_FEATURE_KEY, [
          StorefrontSettingsController.prototype[route],
          StorefrontSettingsController,
        ]),
      ).toBeUndefined();
    }
  });
});

describe('StorefrontSettingsController: delegation', () => {
  it('passes the guarded businessId and the session user to the service', async () => {
    const service = {
      get: jest.fn().mockResolvedValue('view'),
      update: jest.fn().mockResolvedValue('saved'),
    };
    const c = new StorefrontSettingsController(service as never);
    await expect(c.get('b-1')).resolves.toBe('view');
    expect(service.get).toHaveBeenCalledWith('b-1');
    await c.update(
      'b-1',
      { about: 'x' } as never,
      { user: { id: 'u-1' } } as never,
      {
        ip: '1.2.3.4',
        headers: { 'user-agent': 'ua' },
      },
    );
    expect(service.update).toHaveBeenCalledWith(
      'b-1',
      { about: 'x' },
      { userId: 'u-1', ipAddress: '1.2.3.4', userAgent: 'ua' },
    );
  });
});

describe('UpdateStorefrontSettingsDto validation (the controller pipe)', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const meta: ArgumentMetadata = {
    type: 'body',
    metatype: UpdateStorefrontSettingsDto,
  };
  const run = (body: unknown) => pipe.transform(body, meta);

  it('accepts a full, valid body', async () => {
    await expect(
      run({
        expectedVersion: 1,
        theme: {
          basePalette: 'stone',
          accent: '#112233',
          mode: 'light',
          font: 'rounded',
        },
        cover: { url: null, alt: '' },
        announcement: {
          text: 'Hi',
          link: null,
          startsAt: '2026-10-20',
          endsAt: null,
          surfaces: ['online'],
        },
        about: null,
        contactVisibility: {
          phone: false,
          email: false,
          address: true,
          map: true,
          hours: true,
        },
        social: { instagram: '@x' },
        links: [{ label: 'Menu', url: 'https://x.in/m.pdf', kind: 'menu' }],
        featured: { title: null, itemIds: ['i1'] },
        surfaces: {
          online: { cover: true, featured: true, quickActions: true },
          table: { cover: false, featured: true, quickActions: true },
        },
      }),
    ).resolves.toBeInstanceOf(UpdateStorefrontSettingsDto);
  });

  it.each([
    [
      'a theme without basePalette (required, nullable)',
      { theme: { accent: null, mode: 'auto', font: 'default' } },
    ],
    ['a cover without alt', { cover: { url: null } }],
    ['an unknown top-level key', { css: 'body{}' }],
    [
      'an aggregator social key',
      { social: { zomato: 'https://zomato.com/x' } },
    ],
    [
      'a free font',
      {
        theme: {
          basePalette: null,
          accent: null,
          mode: 'auto',
          font: 'Comic Sans',
        },
      },
    ],
    [
      'a fourth link',
      {
        links: Array.from({ length: 4 }, () => ({
          label: 'a',
          url: 'https://a.in',
          kind: 'other',
        })),
      },
    ],
    [
      'nine featured items',
      {
        featured: {
          title: null,
          itemIds: Array.from({ length: 9 }, (_, i) => `i${i}`),
        },
      },
    ],
    [
      'duplicate featured items',
      { featured: { title: null, itemIds: ['i1', 'i1'] } },
    ],
    [
      'an overlong announcement',
      { announcement: { text: 'x'.repeat(141), surfaces: ['online'] } },
    ],
    ['an overlong about', { about: 'x'.repeat(601) }],
    [
      'a bad day',
      {
        announcement: {
          text: 'x',
          startsAt: '20/10/2026',
          surfaces: ['online'],
        },
      },
    ],
    [
      'an unknown surface',
      { announcement: { text: 'x', surfaces: ['kiosk'] } },
    ],
  ])('refuses %s', async (_, body) => {
    await expect(run(body)).rejects.toBeInstanceOf(BadRequestException);
  });
});
