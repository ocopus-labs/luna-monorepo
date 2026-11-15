import { ConflictException } from '@nestjs/common';
import { CatalogAdoptRepository } from './catalog-adopt';

/**
 * ML-5 review L-c: an add-on stock recipe the plan copies must still be
 * there under the apply's locks; one that vanished refuses the whole apply
 * rather than leaving the brand add-on without stock.
 */
describe('ML-5 CatalogAdoptRepository.copyOptionRecipesInTx', () => {
  const repo = new CatalogAdoptRepository({} as never);

  it('copies the recipe and its lines onto the brand option, for this business only', async () => {
    const tx = {
      recipe: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'r1',
          ownerType: 'catalog_option',
          inventoryItemId: null,
          mode: 'add',
          scaleFactor: null,
          yieldBase: null,
          needsReview: false,
          stopWhenOut: true,
          lines: [
            {
              inventoryItemId: 'thread',
              qty: 1,
              unit: 'pc',
              qtyBase: 1,
              yieldPctOverride: null,
              sortOrder: 0,
            },
          ],
        }),
        create: jest.fn().mockResolvedValue({}),
      },
      recipeLine: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const made = await repo.copyOptionRecipesInTx(
      tx as never,
      'b1',
      [{ recipeId: 'r1', toOptionId: 'brand-opt' }],
      'u1',
    );
    expect(made).toBe(1);
    expect(tx.recipe.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: 'b1', id: 'r1', menuItemId: null },
      }),
    );
    const created = tx.recipe.create.mock.calls[0] as unknown as [
      { data: Record<string, unknown> },
    ];
    expect(created[0].data).toMatchObject({
      businessId: 'b1',
      menuItemId: null,
      optionId: 'brand-opt',
    });
    expect(tx.recipeLine.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          businessId: 'b1',
          inventoryItemId: 'thread',
        }),
      ],
    });
  });

  it('refuses when the recipe vanished meanwhile (409, nothing created)', async () => {
    const tx = {
      recipe: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      recipeLine: { createMany: jest.fn() },
    };
    await expect(
      repo.copyOptionRecipesInTx(
        tx as never,
        'b1',
        [{ recipeId: 'gone', toOptionId: 'brand-opt' }],
        null,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.recipe.create).not.toHaveBeenCalled();
  });
});
