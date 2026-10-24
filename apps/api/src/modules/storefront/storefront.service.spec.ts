import { BadRequestException, ConflictException } from '@nestjs/common';
import { resolveStorefrontSettings, settingsVersionOf } from '@ocopus/domain';
import {
  StorefrontService,
  storefrontPlanBlockedFields,
} from './storefront.service';
import type { UpdateStorefrontSettingsDto } from './dto/storefront-settings.dto';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

/**
 * Settings › Guest pages (GC1): versioned save under the row lock, the shared
 * normalisers applied server-side, tenant-scoped featured check, our-cloud
 * cover rule, old-cover cleanup after commit and a values-free audit row.
 */

const CLOUD = 'luna';
const cover = (id: string, cloud = CLOUD, folder = 'storefront-covers/r-1') =>
  `https://res.cloudinary.com/${cloud}/image/upload/v1760000000/${folder}/${id}.jpg`;

interface Setup {
  settings?: Record<string, unknown>;
  menuItems?: { id: string }[];
  frontendUrl?: string;
  failWrite?: boolean;
}

function setup(opts: Setup = {}) {
  let stored: Record<string, unknown> = { ...(opts.settings ?? {}) };
  const identity = () => ({
    settings: stored,
    logo: 'https://res.cloudinary.com/luna/image/upload/v1/business-logos/l.png',
    description: 'Small plates',
    address: { street: '1 Lane', city: 'Pune', lat: 18.5, lng: 73.8 },
    contact: { phone: '+919800000000', email: 'hi@cafe.in', website: null },
  });
  const audit: any[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'r-1' }]),
    business: {
      findUnique: jest.fn(async () => ({ settings: stored })),
      update: jest.fn(async (args: any) => {
        if (opts.failWrite) throw new Error('write failed');
        stored = args.data.settings;
        return identity();
      }),
    },
    auditLog: { create: jest.fn(async (args: any) => audit.push(args.data)) },
  };
  const prisma = withStaleCatalogReads({
    business: { findUnique: jest.fn(async () => identity()) },
    catalogHead: {
      findFirst: jest.fn(async () => ({
        categories: { items: opts.menuItems ?? [{ id: 'i1' }, { id: 'i2' }] },
      })),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  });
  const cloudinary = {
    cloudName: () => CLOUD,
    deleteImage: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    get: (k: string) =>
      k === 'FRONTEND_URL'
        ? (opts.frontendUrl ?? 'https://app.luna.in')
        : undefined,
  };
  const emitter = { emit: jest.fn() };
  const media = {
    uploadImageTo: jest.fn().mockResolvedValue({ url: 'u' }),
  };
  const service = new StorefrontService(
    prisma as never,
    cloudinary as never,
    media as never,
    config as never,
    emitter as never,
  );
  return {
    service,
    prisma,
    tx,
    cloudinary,
    media,
    emitter,
    audit,
    stored: () => stored,
  };
}

const actor = { userId: 'u-1', ipAddress: '10.0.0.1', userAgent: 'jest' };
/** A Pro business's access state: themes and the mark switch both granted. */
const PRO = {
  tier: 'PRO' as const,
  enabledFeatures: [] as string[],
  grants: [] as string[],
  featureGraceExpiresAt: null,
};
const dto = (d: Partial<UpdateStorefrontSettingsDto>) =>
  d as UpdateStorefrontSettingsDto;

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(BadRequestException);
  return ((e as BadRequestException).getResponse() as { code?: string }).code;
}

describe('StorefrontService.get', () => {
  it('reads the defaults, version 0 and the identity sources for a business that never saved', async () => {
    const { service, prisma } = setup();
    const res = await service.get('r-1', PRO);
    expect(prisma.business.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r-1' } }),
    );
    expect(res.version).toBe(0);
    expect(res.settings.theme).toEqual({
      basePalette: null,
      accent: null,
      mode: 'auto',
      font: 'default',
    });
    expect(res.settings.surfaces.table.cover).toBe(false);
    expect(res.derived).toEqual({
      basePalette: 'luna',
      accent: null,
      accentFallback: false,
      warnings: [],
    });
    expect(res.sources).toEqual({
      logo: 'https://res.cloudinary.com/luna/image/upload/v1/business-logos/l.png',
      description: 'Small plates',
      address: '1 Lane, Pune',
      hasMapPin: true,
      contact: { phone: '+919800000000', email: 'hi@cafe.in', website: null },
      hoursConfigured: false,
    });
    // A Pro business: themes publish and the mark may be switched off.
    expect(res.policy).toEqual({
      poweredBy: true,
      poweredByRemovable: true,
      themes: true,
    });
  });

  it('derives AA tokens and the near-status warning for a saved accent', async () => {
    const { service } = setup({
      settings: { storefront: { theme: { accent: '#c62828' } } },
    });
    const res = await service.get('r-1', PRO);
    expect(res.derived.accent?.light.primaryInk).toBeDefined();
    expect(res.derived.warnings).toEqual(['accent_near_status']);
  });
});

describe('StorefrontService.update', () => {
  it('stores the normalised values, bumps the section version and keeps other settings', async () => {
    const { service, stored, emitter } = setup({
      settings: {
        palette: 'graphite',
        versions: { storefront: 2, hours: 5 },
        ordering: { x: 1 },
      },
    });
    const res = await service.update(
      'r-1',
      dto({
        expectedVersion: 2,
        theme: {
          basePalette: null,
          accent: ' #FFD400 ',
          mode: 'dark',
          font: 'serif',
        },
        announcement: {
          text: '  Live music‮ Fri 8 pm ',
          link: 'example.org/events',
          startsAt: '2026-10-20',
          endsAt: null,
          surfaces: ['table', 'online'],
        },
        about: 'Since 1999.\r\n\r\n\r\nWood-fired.',
        social: { instagram: '@cafe.pune', whatsapp: '98765 43210', x: '' },
        links: [
          {
            label: ' Full menu ',
            url: 'https://cafe.in/menu.pdf',
            kind: 'menu',
          },
        ],
        featured: { title: null, itemIds: ['i2', 'i1'] },
      }),
      actor,
      PRO,
    );
    const s = stored();
    expect(settingsVersionOf(s, 'storefront')).toBe(3);
    expect(settingsVersionOf(s, 'hours')).toBe(5);
    expect(s.palette).toBe('graphite');
    expect(s.ordering).toEqual({ x: 1 });
    const sf = s.storefront as Record<string, any>;
    expect(sf.theme).toEqual({
      basePalette: null,
      accent: '#ffd400',
      mode: 'dark',
      font: 'serif',
    });
    expect(sf.announcement).toEqual({
      text: 'Live music Fri 8 pm',
      link: 'https://example.org/events',
      startsAt: '2026-10-20',
      endsAt: null,
      surfaces: ['online', 'table'],
    });
    expect(sf.about).toBe('Since 1999.\n\nWood-fired.');
    expect(sf.social).toEqual({
      instagram: 'https://www.instagram.com/cafe.pune/',
      whatsapp: 'https://wa.me/919876543210',
    });
    expect(sf.links).toEqual([
      { label: 'Full menu', url: 'https://cafe.in/menu.pdf', kind: 'menu' },
    ]);
    expect(sf.featured).toEqual({ title: null, itemIds: ['i2', 'i1'] });
    // Untouched keys keep their defaults.
    expect(sf.surfaces.table).toEqual({
      cover: false,
      featured: true,
      quickActions: true,
    });

    expect(res.version).toBe(3);
    expect(res.derived.accent).not.toBeNull();
    expect(emitter.emit).toHaveBeenCalledWith(
      'settings.changed',
      expect.objectContaining({ businessId: 'r-1', sections: ['storefront'] }),
    );
  });

  it('409s a stale expectedVersion and writes nothing', async () => {
    const { service, tx } = setup({
      settings: { versions: { storefront: 4 } },
    });
    await expect(
      service.update(
        'r-1',
        dto({ expectedVersion: 3, about: 'x' }),
        actor,
        PRO,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.business.update).not.toHaveBeenCalled();
  });

  it('takes the row lock on this business before reading', async () => {
    const { service, tx } = setup();
    await service.update('r-1', dto({ about: 'Hello' }), actor, PRO);
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'r-1',
    );
    expect(tx.business.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r-1' } }),
    );
  });

  it('audits the changed top-level keys only, never their values', async () => {
    const { service, audit } = setup();
    await service.update(
      'r-1',
      dto({ about: 'Secret promo text', social: { instagram: '@cafe' } }),
      actor,
      PRO,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      businessId: 'r-1',
      userId: 'u-1',
      action: 'storefront.updated',
      details: { changedKeys: ['about', 'social'] },
    });
    expect(JSON.stringify(audit[0])).not.toContain('Secret promo');
    expect(JSON.stringify(audit[0])).not.toContain('instagram.com');
  });

  describe('tenant isolation: featured items', () => {
    it("checks ids against this business's own menu (restaurantId in the query)", async () => {
      const { service, prisma } = setup();
      await service.update(
        'r-1',
        dto({ featured: { title: 'Picks', itemIds: ['i1'] } }),
        actor,
        PRO,
      );
      expect(prisma.catalogHead.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { businessId: 'r-1' } }),
      );
    });

    it("refuses an id that is only on another business's menu", async () => {
      const { service, tx } = setup({ menuItems: [{ id: 'i1' }] });
      const p = service.update(
        'r-1',
        dto({ featured: { title: null, itemIds: ['i1', 'other-biz-item'] } }),
        actor,
        PRO,
      );
      expect(await codeOf(p)).toBe('STOREFRONT_FEATURED_UNKNOWN_ITEM');
      expect(tx.business.update).not.toHaveBeenCalled();
    });

    it('needs no menu read when no featured ids are sent', async () => {
      const { service, prisma } = setup();
      await service.update(
        'r-1',
        dto({ featured: { title: null, itemIds: [] } }),
        actor,
        PRO,
      );
      expect(prisma.catalogHead.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('cover', () => {
    it('accepts our cloud + storefront-covers only', async () => {
      const { service, stored } = setup();
      await service.update(
        'r-1',
        dto({ cover: { url: cover('abc'), alt: 'Terrace‮' } }),
        actor,
        PRO,
      );
      expect((stored().storefront as any).cover).toEqual({
        url: cover('abc'),
        alt: 'Terrace',
      });
    });

    it.each([
      ['another cloud', cover('abc', 'evil')],
      ['another folder', cover('abc', CLOUD, 'catalog-images')],
      [
        "another business's cover",
        cover('abc', CLOUD, 'storefront-covers/r-2'),
      ],
      ['the shared root folder', cover('abc', CLOUD, 'storefront-covers')],
      ['a hotlink', 'https://evil.io/pixel.jpg'],
      [
        'a transformation',
        `https://res.cloudinary.com/${CLOUD}/image/upload/w_10/v1/storefront-covers/a.jpg`,
      ],
    ])('refuses %s with STOREFRONT_IMAGE_NOT_OURS', async (_, url) => {
      const { service } = setup();
      expect(
        await codeOf(
          service.update('r-1', dto({ cover: { url, alt: '' } }), actor, PRO),
        ),
      ).toBe('STOREFRONT_IMAGE_NOT_OURS');
    });

    it("never deletes another business's image, even if one was stored before this rule", async () => {
      const { service, cloudinary } = setup({
        settings: {
          storefront: {
            cover: {
              url: cover('theirs', CLOUD, 'storefront-covers/r-2'),
              alt: '',
            },
          },
        },
      });
      await service.update(
        'r-1',
        dto({ cover: { url: null, alt: '' } }),
        actor,
        PRO,
      );
      expect(cloudinary.deleteImage).not.toHaveBeenCalled();
    });

    it('uploads a cover into this business folder only', async () => {
      const { service, media } = setup();
      await service.uploadCover('r-1', { buffer: Buffer.from('x'), size: 1 });
      expect(media.uploadImageTo).toHaveBeenCalledWith(expect.anything(), {
        folder: 'storefront-covers/r-1',
        maxDimension: 2400,
      });
    });

    it('deletes the replaced cover at the image host after the commit', async () => {
      const { service, cloudinary } = setup({
        settings: { storefront: { cover: { url: cover('old'), alt: '' } } },
      });
      await service.update(
        'r-1',
        dto({ cover: { url: cover('new'), alt: '' } }),
        actor,
        PRO,
      );
      expect(cloudinary.deleteImage).toHaveBeenCalledWith(
        'storefront-covers/r-1/old',
      );
    });

    it('deletes a removed cover; keeps it when unchanged; never deletes when the save fails', async () => {
      const removed = setup({
        settings: { storefront: { cover: { url: cover('old'), alt: '' } } },
      });
      await removed.service.update(
        'r-1',
        dto({ cover: { url: null, alt: '' } }),
        actor,
        PRO,
      );
      expect(removed.cloudinary.deleteImage).toHaveBeenCalledWith(
        'storefront-covers/r-1/old',
      );

      const same = setup({
        settings: { storefront: { cover: { url: cover('old'), alt: '' } } },
      });
      await same.service.update(
        'r-1',
        dto({ cover: { url: cover('old'), alt: 'New alt' } }),
        actor,
        PRO,
      );
      expect(same.cloudinary.deleteImage).not.toHaveBeenCalled();

      const failed = setup({
        settings: { storefront: { cover: { url: cover('old'), alt: '' } } },
        failWrite: true,
      });
      await expect(
        failed.service.update(
          'r-1',
          dto({ cover: { url: null, alt: '' } }),
          actor,
          PRO,
        ),
      ).rejects.toThrow();
      expect(failed.cloudinary.deleteImage).not.toHaveBeenCalled();
    });
  });

  describe('links', () => {
    it('refuses an aggregator link (decision Q3)', async () => {
      const { service } = setup();
      const p = service.update(
        'r-1',
        dto({
          links: [
            {
              label: 'Order on Zomato',
              url: 'https://www.zomato.com/pune/cafe',
              kind: 'other',
            },
          ],
        }),
        actor,
        PRO,
      );
      expect(await codeOf(p)).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    });

    it("refuses a link into the staff app's own host", async () => {
      const { service } = setup({
        frontendUrl: 'http://localhost:5173,https://app.luna.in',
      });
      const p = service.update(
        'r-1',
        dto({
          announcement: {
            text: 'Hi',
            link: 'https://app.luna.in/login',
            startsAt: null,
            endsAt: null,
            surfaces: ['online'],
          },
        }),
        actor,
        PRO,
      );
      expect(await codeOf(p)).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    });

    it('refuses a non-https or look-alike social link with the right code', async () => {
      const { service } = setup();
      expect(
        await codeOf(
          service.update(
            'r-1',
            dto({
              links: [{ label: 'x', url: 'http://cafe.in', kind: 'other' }],
            }),
            actor,
            PRO,
          ),
        ),
      ).toBe('STOREFRONT_LINK_INVALID');
      expect(
        await codeOf(
          service.update(
            'r-1',
            dto({
              social: { instagram: 'https://instagram.com.evil.io/cafe' },
            }),
            actor,
            PRO,
          ),
        ),
      ).toBe('STOREFRONT_LINK_HOST_NOT_ALLOWED');
    });
  });

  it('refuses a malformed accent with STOREFRONT_ACCENT_INVALID', async () => {
    const { service } = setup();
    const p = service.update(
      'r-1',
      dto({
        theme: {
          basePalette: null,
          accent: 'red',
          mode: 'auto',
          font: 'default',
        },
      }),
      actor,
      PRO,
    );
    expect(await codeOf(p)).toBe('STOREFRONT_ACCENT_INVALID');
  });

  it('clears the announcement with null, or when its text cleans to nothing', async () => {
    const { service, stored } = setup({
      settings: {
        storefront: { announcement: { text: 'Old', surfaces: ['online'] } },
      },
    });
    await service.update('r-1', dto({ announcement: null }), actor, PRO);
    expect((stored().storefront as any).announcement).toBeNull();
    await service.update(
      'r-1',
      dto({
        announcement: {
          text: '‮​',
          link: null,
          startsAt: null,
          endsAt: null,
          surfaces: ['online'],
        },
      }),
      actor,
      PRO,
    );
    expect((stored().storefront as any).announcement).toBeNull();
  });

  it('refuses an announcement that ends before it starts', async () => {
    const { service } = setup();
    await expect(
      service.update(
        'r-1',
        dto({
          announcement: {
            text: 'x',
            link: null,
            startsAt: '2026-10-20',
            endsAt: '2026-10-19',
            surfaces: ['online'],
          },
        }),
        actor,
        PRO,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('StorefrontService: owner text is plain text (GC4, no @Sanitize)', () => {
  it('keeps "<12" and a literal "<script>" as text, strips bidi and control characters', async () => {
    const { service, stored } = setup();
    await service.update(
      'r-1',
      dto({
        announcement: {
          text: 'Kids <12 eat free <script>alert(1)</script>‮​gnp.exe',
          link: null,
          startsAt: null,
          endsAt: null,
          surfaces: ['online', 'table'],
        },
        about: 'Under <18? Ask for the <b>mocktail</b> list.⁦x⁩\u0007',
        links: [
          { label: 'Menu <PDF>', url: 'https://cafe.in/m', kind: 'menu' },
        ],
        featured: { title: 'Top <5> picks', itemIds: [] },
        cover: { url: null, alt: 'ignored without a url' },
      }),
      actor,
      PRO,
    );
    const sf = stored().storefront as {
      announcement: { text: string };
      about: string;
      links: { label: string }[];
      featured: { title: string };
    };
    expect(sf.announcement.text).toBe(
      'Kids <12 eat free <script>alert(1)</script>gnp.exe',
    );
    expect(sf.about).toBe('Under <18? Ask for the <b>mocktail</b> list.x');
    expect(sf.links[0].label).toBe('Menu <PDF>');
    expect(sf.featured.title).toBe('Top <5> picks');
  });
});

describe('StorefrontService.resetBranding (GC4 takedown)', () => {
  const branded = {
    versions: { storefront: 6, hours: 2 },
    palette: 'graphite',
    storefront: {
      theme: {
        basePalette: 'stone',
        accent: '#c2410c',
        mode: 'dark',
        font: 'serif',
      },
      cover: { url: cover('old'), alt: 'Our terrace' },
      announcement: {
        text: 'Win a phone: example.org',
        link: 'https://example.org/win',
        startsAt: null,
        endsAt: null,
        surfaces: ['online'],
      },
      about: 'Some text',
      contactVisibility: {
        phone: true,
        email: false,
        address: true,
        map: false,
        hours: true,
      },
      social: { instagram: 'https://www.instagram.com/cafe/' },
      links: [{ label: 'Prize', url: 'https://example.org/p', kind: 'other' }],
      featured: { title: 'Free stuff', itemIds: ['i1'] },
    },
  };

  it('clears owner text, links and the cover; keeps theme, toggles and featured ids; bumps the version', async () => {
    const { service, stored, tx, emitter } = setup({ settings: branded });
    const audit = jest.fn().mockResolvedValue(undefined);
    const res = await service.resetBranding('r-1', 'admin-1', audit);
    expect(res.clearedKeys).toEqual([
      'cover',
      'announcement',
      'about',
      'social',
      'links',
      'featured',
    ]);
    expect(res.version).toBe(7);
    const s = stored();
    const sf = s.storefront as Record<string, any>;
    expect(sf.cover).toEqual({ url: null, alt: '' });
    expect(sf.announcement).toBeNull();
    expect(sf.about).toBeNull();
    expect(sf.social).toEqual({});
    expect(sf.links).toEqual([]);
    expect(sf.featured).toEqual({ title: null, itemIds: ['i1'] });
    expect(sf.theme).toEqual(branded.storefront.theme);
    expect(sf.contactVisibility).toEqual(branded.storefront.contactVisibility);
    expect(s.palette).toBe('graphite');
    expect(settingsVersionOf(s, 'hours')).toBe(2);
    // Row lock on this business only.
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'r-1',
    );
    expect(tx.business.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'r-1' } }),
    );
    // The platform audit runs inside the same transaction, with the keys.
    expect(audit).toHaveBeenCalledWith(tx, res.clearedKeys);
    expect(emitter.emit).toHaveBeenCalledWith(
      'settings.changed',
      expect.objectContaining({ businessId: 'r-1', sections: ['storefront'] }),
    );
  });

  it('writes a tenant audit row with keys only, never the removed text', async () => {
    const { service, audit } = setup({ settings: branded });
    await service.resetBranding('r-1', 'admin-1', jest.fn());
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      businessId: 'r-1',
      userId: 'admin-1',
      action: 'storefront.reset_by_platform',
    });
    const json = JSON.stringify(audit[0]);
    expect(json).not.toContain('example.org');
    expect(json).not.toContain('Win a phone');
  });

  it("deletes the old cover after commit, only from this business's folder", async () => {
    const { service, cloudinary } = setup({ settings: branded });
    await service.resetBranding('r-1', 'admin-1', jest.fn());
    expect(cloudinary.deleteImage).toHaveBeenCalledWith(
      'storefront-covers/r-1/old',
    );

    const foreign = setup({
      settings: {
        storefront: {
          ...branded.storefront,
          cover: { url: cover('x', CLOUD, 'storefront-covers/r-2'), alt: '' },
        },
      },
    });
    await foreign.service.resetBranding('r-1', 'admin-1', jest.fn());
    expect(foreign.cloudinary.deleteImage).not.toHaveBeenCalled();
  });

  it('commits nothing and deletes nothing when the audit write fails', async () => {
    const { service, tx, cloudinary } = setup({ settings: branded });
    await expect(
      service.resetBranding('r-1', 'admin-1', () =>
        Promise.reject(new Error('audit down')),
      ),
    ).rejects.toThrow('audit down');
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(cloudinary.deleteImage).not.toHaveBeenCalled();
  });

  it('on a business that never set Guest pages up: audits, writes nothing, stays unconfigured', async () => {
    const { service, tx, emitter, stored } = setup({
      settings: { palette: 'luna' },
    });
    const audit = jest.fn().mockResolvedValue(undefined);
    const res = await service.resetBranding('r-1', 'admin-1', audit);
    expect(res).toEqual({ clearedKeys: [], version: 0 });
    expect(audit).toHaveBeenCalledWith(tx, []);
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
    expect(stored().storefront).toBeUndefined();
  });

  it('404s an unknown business', async () => {
    const { service, tx } = setup();
    tx.business.findUnique.mockResolvedValueOnce(null as never);
    await expect(
      service.resetBranding('nope', 'admin-1', jest.fn()),
    ).rejects.toThrow('Business not found');
  });
});

describe('StorefrontService: guest languages and owner text in hi/mr (i18n PR 4)', () => {
  it('stores the offered languages and the default; English only until set', async () => {
    const { service, stored } = setup();
    const before = await service.get('r-1', PRO);
    expect(before.settings.languages).toEqual({
      offered: ['en'],
      default: 'en',
    });
    const res = await service.update(
      'r-1',
      dto({ languages: { offered: ['mr', 'en'], default: 'mr' } }),
      actor,
      PRO,
    );
    expect((stored().storefront as any).languages).toEqual({
      offered: ['en', 'mr'],
      default: 'mr',
    });
    expect(res.settings.languages).toEqual({
      offered: ['en', 'mr'],
      default: 'mr',
    });
  });

  it('refuses a default that is not offered', async () => {
    const { service, tx } = setup();
    await expect(
      service.update(
        'r-1',
        dto({ languages: { offered: ['en', 'hi'], default: 'mr' } }),
        actor,
        PRO,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.business.update).not.toHaveBeenCalled();
  });

  it('cleans and stores the announcement, about and featured title in hi/mr', async () => {
    const { service, stored } = setup();
    const res = await service.update(
      'r-1',
      dto({
        announcement: {
          text: 'Diwali thali',
          link: null,
          startsAt: null,
          endsAt: null,
          surfaces: ['online', 'table'],
          translations: { hi: 'दिवाली थाली‮', mr: '   ' },
        },
        about: 'Family kitchen',
        aboutTranslations: { mr: 'घरगुती स्वयंपाकघर\n\n\nसन 1998 पासून' },
        featured: {
          title: 'Picks',
          itemIds: ['i1'],
          titleTranslations: { hi: 'ख़ास' },
        },
      }),
      actor,
      PRO,
    );
    const sf = stored().storefront as any;
    expect(sf.announcement.translations).toEqual({ hi: 'दिवाली थाली' });
    expect(sf.aboutTranslations).toEqual({
      mr: 'घरगुती स्वयंपाकघर\n\nसन 1998 पासून',
    });
    expect(sf.featured.titleTranslations).toEqual({ hi: 'ख़ास' });
    expect(res.settings.aboutTranslations).toEqual(sf.aboutTranslations);
  });

  it('drops the about translations when the about text is cleared', async () => {
    const { service, stored } = setup({
      settings: { storefront: { about: 'x', aboutTranslations: { hi: 'य' } } },
    });
    await service.update('r-1', dto({ about: null }), actor, PRO);
    expect((stored().storefront as any).aboutTranslations).toBeUndefined();
  });

  it('a platform takedown clears the owner text in every language', async () => {
    const { service, stored } = setup({
      settings: {
        storefront: {
          about: 'Some text',
          aboutTranslations: { hi: 'कुछ' },
          announcement: {
            text: 'x',
            surfaces: ['online'],
            translations: { mr: 'य' },
          },
          featured: {
            title: 'Free',
            itemIds: ['i1'],
            titleTranslations: { hi: 'मुफ़्त' },
          },
          languages: { offered: ['en', 'hi'], default: 'hi' },
        },
      },
    });
    await service.resetBranding('r-1', 'admin-1', jest.fn());
    const sf = stored().storefront as any;
    expect(sf.aboutTranslations).toBeUndefined();
    expect(sf.announcement).toBeNull();
    expect(sf.featured).toEqual({ title: null, itemIds: ['i1'] });
    // Not free text: the language choice stays.
    expect(sf.languages).toEqual({ offered: ['en', 'hi'], default: 'hi' });
  });
});

describe('StorefrontService: about translations need an about text (i18n PR 4)', () => {
  it('drops translations sent without any about text', async () => {
    const { service, stored } = setup();
    await service.update(
      'r-1',
      dto({ aboutTranslations: { hi: 'परिचय' } }),
      actor,
      PRO,
    );
    expect((stored().storefront as any).aboutTranslations).toBeUndefined();
  });
});

/** The saved `settings.storefront` (CX1 specs). */
const savedSection = (s: Record<string, unknown>) =>
  s.storefront as {
    home: { landing: string; hidden: string[] };
    reviews: { public: boolean; dishReviews: boolean };
  };

describe('StorefrontService: home and reviews (consumer-pages-plan v2, CX1)', () => {
  it('reads the defaults for a business that never saved: landing auto, reviews private', async () => {
    const { service } = setup();
    const res = await service.get('r-1', PRO);
    expect(res.settings.home).toEqual({ landing: 'auto', hidden: [] });
    expect(res.settings.reviews).toEqual({ public: false, dishReviews: true });
  });

  it('stores the landing and hidden actions in page order, and audits the keys only', async () => {
    const { service, stored, audit } = setup();
    const res = await service.update(
      'r-1',
      dto({
        home: { landing: 'home', hidden: ['directions', 'call'] },
        reviews: { public: true, dishReviews: false },
      }),
      actor,
      PRO,
    );
    expect(savedSection(stored()).home).toEqual({
      landing: 'home',
      hidden: ['call', 'directions'],
    });
    expect(savedSection(stored()).reviews).toEqual({
      public: true,
      dishReviews: false,
    });
    expect(res.settings.home).toEqual({
      landing: 'home',
      hidden: ['call', 'directions'],
    });
    expect(audit[0].details).toEqual({ changedKeys: ['home', 'reviews'] });
  });

  it('a save of another key keeps the saved home and reviews', async () => {
    const { service, stored } = setup({
      settings: {
        storefront: {
          home: { landing: 'order', hidden: ['menu'] },
          reviews: { public: true, dishReviews: true },
        },
      },
    });
    await service.update('r-1', dto({ about: 'Small plates' }), actor, PRO);
    expect(savedSection(stored()).home).toEqual({
      landing: 'order',
      hidden: ['menu'],
    });
    expect(savedSection(stored()).reviews.public).toBe(true);
  });

  it('a platform takedown keeps the home and reviews switches (not owner text)', async () => {
    const { service, stored } = setup({
      settings: {
        storefront: {
          about: 'Hi',
          home: { landing: 'home', hidden: [] },
          reviews: { public: true, dishReviews: true },
        },
      },
    });
    const res = await service.resetBranding('r-1', 'admin-1', async () => {});
    expect(res.clearedKeys).toEqual(['about']);
    expect(savedSection(stored()).home.landing).toBe('home');
    expect(savedSection(stored()).reviews.public).toBe(true);
  });
});

describe('pricing v3 §3.5–3.6: guest page themes and "Powered by Luna"', () => {
  const FREE = {
    tier: 'FREE' as const,
    enabledFeatures: [] as string[],
    grants: [] as string[],
    featureGraceExpiresAt: null,
  };
  const STARTER = { ...FREE, tier: 'STARTER' as const };
  const DARK = {
    basePalette: null,
    accent: null,
    mode: 'dark',
    font: 'default',
  };

  it('Free: a theme, announcement, featured row or link is refused with the fields named', async () => {
    const { service, tx } = setup();
    const err = await service
      .update(
        'r-1',
        dto({
          theme: DARK,
          announcement: { text: 'Diwali thali', surfaces: ['online', 'table'] },
          links: [
            {
              label: 'Menu PDF',
              url: 'https://cafe.in/menu.pdf',
              kind: 'menu',
            },
          ],
          about: 'Hello',
        } as never),
        actor,
        FREE,
      )
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      feature: 'guest-page-themes',
      requiredTier: 'STARTER',
      details: { fields: ['theme', 'announcement', 'links'] },
    });
    expect(tx.business.update).not.toHaveBeenCalled();
  });

  it('Free: identity fields save; unchanged themed values from before a lapse ride along', async () => {
    const { service, tx } = setup({
      settings: {
        storefront: { theme: { mode: 'dark' }, announcement: { text: 'Old' } },
      },
    });
    await service.update(
      'r-1',
      dto({ about: 'Hello', theme: DARK } as never),
      actor,
      FREE,
    );
    expect(tx.business.update).toHaveBeenCalled();
  });

  it('Free: clearing a themed value back to its default is always allowed', async () => {
    const { service, tx } = setup({
      settings: { storefront: { announcement: { text: 'Old' } } },
    });
    await service.update(
      'r-1',
      dto({ announcement: null } as never),
      actor,
      FREE,
    );
    expect(tx.business.update).toHaveBeenCalled();
  });

  it('Starter: themes save; hiding the mark needs white-label (PRO)', async () => {
    const { service, tx } = setup();
    await service.update('r-1', dto({ theme: DARK } as never), actor, STARTER);
    expect(tx.business.update).toHaveBeenCalledTimes(1);
    const err = await service
      .update('r-1', dto({ poweredBy: false } as never), actor, STARTER)
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'FEATURE_NOT_IN_PLAN',
      feature: 'white-label',
      requiredTier: 'PRO',
      details: { fields: ['poweredBy'] },
    });
  });

  it('Pro: the owner hides the mark; the policy says so', async () => {
    const { service } = setup();
    const res = await service.update(
      'r-1',
      dto({ poweredBy: false } as never),
      actor,
      PRO,
    );
    expect(res.settings.poweredBy).toBe(false);
    expect(res.policy).toEqual({
      poweredBy: false,
      poweredByRemovable: true,
      themes: true,
    });
  });

  it('the policy on a lapsed plan: saved values kept, not published, the mark back', async () => {
    const { service } = setup({
      settings: { storefront: { theme: { mode: 'dark' }, poweredBy: false } },
    });
    const res = await service.get('r-1', FREE);
    expect(res.settings.theme.mode).toBe('dark');
    expect(res.settings.poweredBy).toBe(false);
    expect(res.policy).toEqual({
      poweredBy: true,
      poweredByRemovable: false,
      themes: false,
    });
  });
});

describe('storefrontPlanBlockedFields', () => {
  const base = resolveStorefrontSettings(undefined);
  it('only changed, non-default themed keys count; poweredBy needs the mark switch', () => {
    const plan = { themes: false, poweredByRemovable: false };
    expect(
      storefrontPlanBlockedFields(base, { ...base, about: 'x' }, plan),
    ).toEqual([]);
    expect(
      storefrontPlanBlockedFields(
        base,
        { ...base, featured: { title: 'Top', itemIds: ['i1'] } },
        plan,
      ),
    ).toEqual(['featured']);
    expect(
      storefrontPlanBlockedFields(base, { ...base, poweredBy: false }, plan),
    ).toEqual(['poweredBy']);
    expect(
      storefrontPlanBlockedFields(
        base,
        { ...base, poweredBy: false },
        { themes: true, poweredByRemovable: true },
      ),
    ).toEqual([]);
  });
});
