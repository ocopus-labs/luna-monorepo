import { ConflictException } from '@nestjs/common';
import { MenuService } from './menu.service';
import {
  MENU_TEMPLATES,
  RETAIL_TEMPLATE_KEYS,
  getTemplatesForBusinessType,
} from './config/menu-templates';
import type { MenuItem } from './interfaces';

/**
 * QA ONB-2: a shop's setup offers retail templates (styles with sizes and
 * colours, HSN codes), and seeding one makes each style's variants with the
 * RX-13 generator after the items are written.
 */
describe('retail menu templates (QA ONB-2)', () => {
  it('offers a shop only the retail templates, and food types none of them', () => {
    expect(getTemplatesForBusinessType('retail')).toEqual([
      'apparel',
      'footwear',
      'general-store',
    ]);
    for (const type of ['food_truck', 'restaurant', 'cafe', 'bar']) {
      for (const key of RETAIL_TEMPLATE_KEYS) {
        expect(getTemplatesForBusinessType(type)).not.toContain(key);
      }
    }
  });

  it('gives every retail item an HSN code and every style unique SKU tokens', () => {
    for (const key of RETAIL_TEMPLATE_KEYS) {
      const items = MENU_TEMPLATES[key].categories.flatMap((c) => c.items);
      const names = items.map((i) => i.name);
      expect(new Set(names).size).toBe(names.length);
      const styles = items
        .map((i) => i.variants?.styleCode)
        .filter((s): s is string => !!s);
      expect(new Set(styles).size).toBe(styles.length);
      for (const item of items) {
        // CQ-18: a 6-digit subheading, usable on an e-invoice as is.
        expect(item.taxCode).toMatch(/^\d{6}$/);
        // No food fields on a shop's item.
        expect(item.isVegetarian).toBeUndefined();
        expect(item.preparationTime).toBeUndefined();
        if (item.variants) {
          expect(item.variants.styleCode).not.toBe('');
          expect(item.variants.mrp).toBe(item.price);
          expect(item.variants.axes.length).toBeGreaterThan(0);
        }
      }
    }
  });

  const build = (opts: { inventory: boolean; failFor?: string }) => {
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({
          enabledFeatures: opts.inventory ? ['menu', 'inventory'] : ['menu'],
          settings: {},
        }),
      },
    };
    const generator = {
      generate: jest.fn(
        (_b: string, itemId: string, dto: { axes: { values: string[] }[] }) => {
          if (itemId === opts.failFor) {
            return Promise.reject(
              new ConflictException({ code: 'VARIANT_GEN_CODE_CLASH' }),
            );
          }
          const n = dto.axes.reduce((p, a) => p * a.values.length, 1);
          return Promise.resolve({
            item: {} as MenuItem,
            addedIds: Array.from({ length: n }, (_, i) => `${itemId}-v${i}`),
            stockLinked: 0,
          });
        },
      ),
    };
    const service = new MenuService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      generator as never,
    );
    // The catalog write itself is covered elsewhere; here it returns ids.
    const created: MenuItem[] = [];
    jest
      .spyOn(
        service as unknown as { createInOneWrite: () => Promise<unknown> },
        'createInOneWrite',
      )
      .mockImplementation((...args: unknown[]) => {
        const groups = args[2] as {
          category: { name: string };
          items: { name: string; taxCode?: string; styleCode?: string }[];
        }[];
        for (const g of groups) {
          for (const i of g.items) {
            created.push({ id: `id-${created.length}`, ...i } as MenuItem);
          }
        }
        return Promise.resolve({
          categories: groups.map((g, i) => ({ id: `c${i}`, ...g.category })),
          items: created,
          reused: 0,
        });
      });
    return { service, generator, created };
  };

  it('seeds the clothing template with each style’s variants, stock-linked when Inventory is on', async () => {
    const { service, generator, created } = build({ inventory: true });
    const out = await service.seedTemplate('b1', 'u1', 'apparel');
    const items = MENU_TEMPLATES.apparel.categories.flatMap((c) => c.items);
    expect(out).toEqual({ categoriesCreated: 4, itemsCreated: items.length });
    // The item rows carry the HSN and the style code.
    const tee = created.find((i) => i.name === 'Cotton Crew T-shirt');
    expect(tee).toMatchObject({ taxCode: '610910', styleCode: 'TEE-CREW' });
    expect(generator.generate).toHaveBeenCalledTimes(items.length);
    expect(generator.generate).toHaveBeenCalledWith(
      'b1',
      tee.id,
      expect.objectContaining({
        barcode: 'internal',
        styleCode: 'TEE-CREW',
        mrp: 499,
        stockLink: true,
        axes: [
          {
            key: 'colour',
            label: 'Colour',
            values: ['Black', 'White', 'Navy'],
          },
          { key: 'size', label: 'Size', values: ['S', 'M', 'L', 'XL'] },
        ],
      }),
      'u1',
    );
  });

  it('never asks for stock links with Inventory off, and keeps going past a refused style', async () => {
    const { service, generator, created } = build({
      inventory: false,
      failFor: 'id-0',
    });
    await expect(service.seedTemplate('b1', 'u1', 'footwear')).resolves.toEqual(
      {
        categoriesCreated: 5,
        itemsCreated: 8,
      },
    );
    const styled = MENU_TEMPLATES.footwear.categories
      .flatMap((c) => c.items)
      .filter((i) => i.variants);
    expect(generator.generate).toHaveBeenCalledTimes(styled.length);
    for (const call of generator.generate.mock.calls) {
      expect(call[2]).not.toHaveProperty('stockLink');
    }
    // The polish has no variants; it was still created.
    expect(created.some((i) => i.name === 'Shoe Polish')).toBe(true);
  });

  it('makes no variants for a template without styles', async () => {
    const { service, generator } = build({ inventory: true });
    await service.seedTemplate('b1', 'u1', 'general-store');
    expect(generator.generate).not.toHaveBeenCalled();
  });
});
