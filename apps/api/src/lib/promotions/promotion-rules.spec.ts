import {
  businessPromotionsWhere,
  loadBusinessPromotions,
} from './promotion-rules';

describe('businessPromotionsWhere (QA HQ-1)', () => {
  it('own live schemes, plus the brand’s by membership in the brand catalog’s currency', () => {
    expect(businessPromotionsWhere('b-1', 'INR')).toEqual({
      archivedAt: null,
      active: true,
      OR: [
        { businessId: 'b-1' },
        // LOC-1: membership is `businesses.franchise_id`, not the catalog
        // head (an outlet's head keeps its own catalog), and a brand price is
        // never charged in another currency (as the catalog scope).
        {
          franchise: {
            businesses: { some: { id: 'b-1' } },
            catalog: { is: { currency: 'INR' } },
          },
        },
      ],
    });
  });

  it('no known currency: own schemes only (fail closed)', () => {
    expect(businessPromotionsWhere('b-1', null).OR).toEqual([
      { businessId: 'b-1' },
      { id: { in: [] } },
    ]);
  });

  it('the till’s loader reads exactly that, oldest first', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    await loadBusinessPromotions({ promotion: { findMany } }, 'b-1', 'GBP');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: businessPromotionsWhere('b-1', 'GBP'),
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
  });
});
