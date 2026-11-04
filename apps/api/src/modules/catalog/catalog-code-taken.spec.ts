import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { catalogCodeTaken, leftoverCodes } from './catalog-code-taken';
import { catalogWriteError } from './catalog.repository';

/** A duplicate barcode/SKU is a coded 409 the web can name (scan-to-add). */
describe('CATALOG_CODE_TAKEN', () => {
  it('is a 409 with the code and, when known, the codes', () => {
    const err = catalogCodeTaken(['4006381333931', '4006381333931', 7]);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toEqual({
      code: 'CATALOG_CODE_TAKEN',
      message:
        'A barcode or SKU in this change is already used by another item',
      details: { codes: ['4006381333931'] },
    });
  });

  it('has no details when the write does not know the codes', () => {
    expect(catalogCodeTaken().getResponse()).not.toHaveProperty('details');
  });

  it('reads the codes off duplicate-code leftovers', () => {
    expect(
      leftoverCodes([
        { path: 'items/a/barcode', value: 'X1', reason: 'G4-duplicate-code' },
      ]),
    ).toEqual(['X1']);
  });

  it('is what a unique violation on a catalog write becomes', () => {
    const unique = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      { code: 'P2002', clientVersion: 'test', meta: { code: '23505' } },
    );
    const out = catalogWriteError(unique) as ConflictException;
    expect(out).toBeInstanceOf(ConflictException);
    expect(out.getResponse()).toMatchObject({ code: 'CATALOG_CODE_TAKEN' });
  });
});
