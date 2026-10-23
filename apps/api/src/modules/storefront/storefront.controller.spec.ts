import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { SanitizationInterceptor } from 'src/lib/common/interceptors/sanitization.interceptor';
import { Sanitize } from 'src/lib/common/decorators/sanitize.decorator';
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
    // Pricing v3 §3.5: the guard's cached access state rides along.
    const access = { tier: 'STARTER', enabledFeatures: [], grants: [] };
    await expect(
      c.get('b-1', { businessUser: { restaurant: access } }),
    ).resolves.toBe('view');
    expect(service.get).toHaveBeenCalledWith('b-1', access);
    await c.update(
      'b-1',
      { about: 'x' } as never,
      { user: { id: 'u-1' } } as never,
      {
        ip: '1.2.3.4',
        headers: { 'user-agent': 'ua' },
        businessUser: { restaurant: access },
      },
    );
    expect(service.update).toHaveBeenCalledWith(
      'b-1',
      { about: 'x' },
      { userId: 'u-1', ipAddress: '1.2.3.4', userAgent: 'ua' },
      access,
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
        home: { landing: 'home', hidden: ['call', 'directions'] },
        reviews: { public: false, dishReviews: true },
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
      'a ninth link (CX1: up to 8)',
      {
        links: Array.from({ length: 9 }, () => ({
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
    ['an unknown landing', { home: { landing: 'menu', hidden: [] } }],
    ['an unknown home action', { home: { landing: 'auto', hidden: ['tip'] } }],
    [
      'a repeated home action',
      { home: { landing: 'auto', hidden: ['call', 'call'] } },
    ],
    ['a home without hidden', { home: { landing: 'home' } }],
    ['reviews without dishReviews', { reviews: { public: true } }],
    [
      'a non-boolean reviews switch',
      { reviews: { public: 'yes', dishReviews: true } },
    ],
  ])('refuses %s', async (_, body) => {
    await expect(run(body)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('StorefrontSettingsController: plain text reaches the service (GC4)', () => {
  it('has no SanitizationInterceptor: "<12" and "<script>" are not stripped before the service', () => {
    const interceptors = [
      ...((Reflect.getMetadata(
        INTERCEPTORS_METADATA,
        StorefrontSettingsController,
      ) ?? []) as unknown[]),
      ...ALL_ROUTES.flatMap(
        (r) =>
          (Reflect.getMetadata(
            INTERCEPTORS_METADATA,
            StorefrontSettingsController.prototype[r],
          ) ?? []) as unknown[],
      ),
    ];
    expect(interceptors).not.toContain(SanitizationInterceptor);
    // Control: the same lookup does see the decorator where it is applied.
    @Sanitize()
    class WithSanitize {}
    expect(Reflect.getMetadata(INTERCEPTORS_METADATA, WithSanitize)).toContain(
      SanitizationInterceptor,
    );
  });

  it('the validation pipe passes angle brackets and bidi characters through unchanged', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const text = 'Kids <12 eat free <script>alert(1)</script>‮';
    const out = (await pipe.transform(
      {
        announcement: {
          text,
          link: null,
          startsAt: null,
          endsAt: null,
          surfaces: ['online'],
        },
        about: 'Under <18?',
      },
      {
        type: 'body',
        metatype: UpdateStorefrontSettingsDto,
      } as ArgumentMetadata,
    )) as UpdateStorefrontSettingsDto;
    // Cleaning (bidi out, caps) is the service's job, not the transport's.
    expect(out.announcement?.text).toBe(text);
    expect(out.about).toBe('Under <18?');
  });
});
