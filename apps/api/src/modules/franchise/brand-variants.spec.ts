import { ConflictException, ForbiddenException } from '@nestjs/common';
import { BrandCatalogRepository, brandOwner } from 'src/modules/catalog';
import { liveBrandCodes } from 'src/modules/catalog/catalog-brand.repository';
import {
  brandCodeClash,
  MenuVariantGenerateService,
} from 'src/modules/menu/menu-variant-generate.service';
import { BrandCatalogService } from './brand-catalog.service';

/**
 * RX-39: brand (HQ) variant writes. HQ access and the coverage gate run
 * before any write; the variant services get the unforgeable brand owner
 * built from the route's franchise id (never a business id); a member
 * outlet's code clash on the generator is `VARIANT_GEN_CODE_CLASH`; brand
 * variant codes count as brand codes for the member check.
 */

function setup(opts: { deny?: 'access' | 'coverage' } = {}) {
  const franchises = {
    validateFranchiseAccess: jest.fn(() =>
      opts.deny === 'access'
        ? Promise.reject(
            new ForbiddenException({ code: 'FRANCHISE_ACCESS_DENIED' }),
          )
        : Promise.resolve('franchise_owner'),
    ),
    assertHqWritable: jest.fn(() =>
      opts.deny === 'coverage'
        ? Promise.reject(
            new ForbiddenException({ code: 'FEATURE_NOT_IN_PLAN' }),
          )
        : Promise.resolve(),
    ),
  };
  const variants = {
    setItemVariants: jest.fn(() => Promise.resolve({ id: 'i' })),
    updateVariant: jest.fn(() => Promise.resolve({ id: 'i' })),
    deleteVariant: jest.fn(() => Promise.resolve({ id: 'i' })),
  };
  const generator = {
    generateBrand: jest.fn(() =>
      Promise.resolve({
        item: { id: 'i' },
        addedIds: ['v1'],
        stockLinked: 0,
        members: 2,
      }),
    ),
  };
  const svc = new BrandCatalogService(
    franchises as never,
    {} as never,
    {} as never,
    { emit: () => true } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    variants as never,
    generator as never,
  );
  return { svc, franchises, variants, generator };
}

describe('BrandCatalogService brand variants (RX-39)', () => {
  it('checks franchise_owner and coverage, then writes with the brand owner', async () => {
    const { svc, franchises, variants } = setup();
    const dto = { axes: [{ key: 'size', label: 'Size' }], variants: [] };
    await svc.setItemVariants('fr-1', 'i', dto, 'u-1');
    expect(franchises.validateFranchiseAccess).toHaveBeenCalledWith(
      'u-1',
      'fr-1',
      ['franchise_owner'],
    );
    expect(franchises.assertHqWritable).toHaveBeenCalledWith('fr-1', 'u-1');
    expect(variants.setItemVariants).toHaveBeenCalledWith(
      brandOwner('fr-1'),
      'i',
      dto,
      'u-1',
      undefined,
    );
    await svc.updateVariant('fr-1', 'i', 'v', { price: 10 }, 'u-1');
    expect(variants.updateVariant).toHaveBeenCalledWith(
      brandOwner('fr-1'),
      'i',
      'v',
      { price: 10 },
      'u-1',
      undefined,
    );
    await svc.deleteVariant('fr-1', 'i', 'v', 'u-1');
    expect(variants.deleteVariant).toHaveBeenCalledWith(
      brandOwner('fr-1'),
      'i',
      'v',
      'u-1',
      undefined,
    );
  });

  it.each(['access', 'coverage'] as const)(
    'writes nothing when %s is refused',
    async (deny) => {
      const { svc, variants, generator } = setup({ deny });
      await expect(
        svc.updateVariant('fr-1', 'i', 'v', { price: 1 }, 'u-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        svc.generateVariants(
          'fr-1',
          'i',
          { axes: [], barcode: 'none' } as never,
          'u-1',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(variants.updateVariant).not.toHaveBeenCalled();
      expect(generator.generateBrand).not.toHaveBeenCalled();
    },
  );

  it('generates on the route franchise only', async () => {
    const { svc, generator } = setup();
    const dto = { axes: [], barcode: 'internal' } as never;
    const out = await svc.generateVariants('fr-1', 'i', dto, 'u-1');
    expect(generator.generateBrand).toHaveBeenCalledWith(
      brandOwner('fr-1'),
      'i',
      dto,
      'u-1',
      undefined,
    );
    expect(out.addedIds).toEqual(['v1']);
  });
});

describe('brand variant codes (RX-39)', () => {
  it('a live item’s variant codes are brand codes; an archived item’s are not', () => {
    const codes = liveBrandCodes({
      items: [
        { id: 'a', barcode: '8901', sku: 'A' } as never,
        { id: 'z', sku: 'Z', archivedAt: '2026-01-01' } as never,
      ],
      variants: [
        { id: 'v1', itemId: 'a', sku: 'A-M', barcode: '2000' } as never,
        { id: 'v2', itemId: 'z', sku: 'Z-M' } as never,
      ],
    });
    expect([...codes].sort()).toEqual(['b:2000', 'b:8901', 's:A', 's:A-M']);
  });

  it('maps a member clash to VARIANT_GEN_CODE_CLASH; other errors pass through', () => {
    const clash = brandCodeClash(
      new ConflictException({
        code: 'CATALOG_ID_COLLISION',
        message: 'x',
        details: { codes: ['LOC-M'] },
      }),
    ) as ConflictException;
    expect(clash.getResponse()).toMatchObject({
      code: 'VARIANT_GEN_CODE_CLASH',
      details: { codes: ['LOC-M'] },
    });
    const idClash = new ConflictException({
      code: 'CATALOG_ID_COLLISION',
      details: { items: ['x'] },
    });
    expect(brandCodeClash(idClash)).toBe(idClash);
    const other = new Error('boom');
    expect(brandCodeClash(other)).toBe(other);
  });
});

describe('MenuVariantGenerateService.generateBrand (RX-39)', () => {
  const ITEM = {
    id: 'polo',
    name: 'Polo',
    price: 999,
    mrp: 1299,
    categoryId: 'c',
    styleCode: 'PL',
    createdAt: '',
    updatedAt: '',
  };
  function gen(opts: { memberSeq?: number; clash?: boolean } = {}) {
    const emitted: unknown[][] = [];
    const prisma = {
      $queryRaw: jest.fn(async () => [{ seq: BigInt(opts.memberSeq ?? 0) }]),
      auditLog: { createMany: jest.fn(async () => ({ count: 2 })) },
    };
    let draftItems: Array<Record<string, unknown>> = [];
    const brand = {
      writeBrand: jest.fn(
        async (
          _f: string,
          mutate: (d: { items: unknown[] }, c: unknown) => unknown,
        ) => {
          if (opts.clash) {
            throw new ConflictException({
              code: 'CATALOG_ID_COLLISION',
              details: { codes: ['PL-NAVY-M'] },
            });
          }
          const draft = { items: [{ ...ITEM }], categories: [] };
          const result = mutate(draft, {});
          draftItems = draft.items as never;
          return {
            result,
            written: true,
            revision: 0,
            menu: { items: draftItems },
            changes: 1,
            members: [
              { businessId: 'b1', revision: 4 },
              { businessId: 'b2', revision: 9 },
            ],
          };
        },
      ),
    };
    const svc = new MenuVariantGenerateService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { emit: (...a: unknown[]) => emitted.push(a) } as never,
      brand as never,
    );
    return { svc, prisma, brand, emitted };
  }
  const BODY = {
    axes: [
      { key: 'colour', label: 'Colour', values: ['Navy'] },
      { key: 'size', label: 'Size', values: ['M', 'L'] },
    ],
    barcode: 'internal',
  } as never;

  it('one brand write; internal codes after the highest any member uses; every member hears it', async () => {
    const g = gen({ memberSeq: 41 });
    const out = await g.svc.generateBrand(
      brandOwner('fr-1'),
      'polo',
      BODY,
      'u1',
    );
    expect(g.brand.writeBrand).toHaveBeenCalledWith(
      'fr-1',
      expect.any(Function),
      { expect: [{ kind: 'item', id: 'polo', version: undefined }] },
    );
    expect(out.addedIds).toHaveLength(2);
    expect(out.stockLinked).toBe(0);
    const seqs = out.item.variants!.map((v) => Number(v.barcode!.slice(2, 12)));
    expect(Math.min(...seqs)).toBe(42);
    // The member read is by franchise id only.
    const q = (g.prisma.$queryRaw.mock.calls[0] as unknown as unknown[]).slice(
      1,
    );
    expect(q).toEqual(['fr-1', 'fr-1']);
    expect(
      g.emitted.map((e) => (e[1] as { businessId: string }).businessId),
    ).toEqual(['b1', 'b2']);
  });

  it('refuses a plain id (only the HQ service builds a brand owner)', async () => {
    const g = gen();
    await expect(
      g.svc.generateBrand('fr-1' as never, 'polo', BODY, 'u1'),
    ).rejects.toThrow('not a brand write owner');
    expect(g.brand.writeBrand).not.toHaveBeenCalled();
  });

  it('refuses stockLink at HQ before any read or write', async () => {
    const g = gen();
    await expect(
      g.svc.generateBrand(
        brandOwner('fr-1'),
        'polo',
        { ...(BODY as object), stockLink: true } as never,
        'u1',
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(g.prisma.$queryRaw).not.toHaveBeenCalled();
    expect(g.brand.writeBrand).not.toHaveBeenCalled();
  });

  it('a member outlet already using a generated code is VARIANT_GEN_CODE_CLASH', async () => {
    const g = gen({ clash: true });
    await expect(
      g.svc.generateBrand(brandOwner('fr-1'), 'polo', BODY, 'u1'),
    ).rejects.toMatchObject({
      response: {
        code: 'VARIANT_GEN_CODE_CLASH',
        details: { codes: ['PL-NAVY-M'] },
      },
    });
    expect(g.emitted).toHaveLength(0);
  });
});

describe('BrandCatalogRepository.enforcePolicyInTx (RX-39)', () => {
  it('checks variant overrides against COALESCE(variant, live item) price', async () => {
    const tx = { $queryRaw: jest.fn(async () => []) };
    await new BrandCatalogRepository(
      {} as never,
      {} as never,
    ).enforcePolicyInTx(tx as never, 'cat-1');
    const sql = (
      tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray]
    )[0].join('?');
    expect(sql).toMatch(
      /WHEN 'variant' THEN \(SELECT COALESCE\(v\.price, i\.price\)[\s\S]*i\.archived_at IS NULL/,
    );
  });
});
