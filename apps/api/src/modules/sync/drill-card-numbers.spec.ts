import { cardNumbersIn, luhnValid } from '../../../test/helpers/card-numbers';

/** F-16: the offline drill's card-number leak check. */
describe('cardNumbersIn (offline drill PAN leak check)', () => {
  it('finds a Luhn-valid card number, bare or grouped, inside JSON', () => {
    expect(cardNumbersIn('{"pan":"4111111111111111"}')).toEqual([
      '4111111111111111',
    ]);
    expect(cardNumbersIn('card 4111 1111 1111 1111 ok')).toEqual([
      '4111111111111111',
    ]);
    expect(cardNumbersIn('card 5500-0000-0000-0004.')).toEqual([
      '5500000000000004',
    ]);
    // 19-digit and 13-digit PANs, glued to letters.
    expect(cardNumbersIn('x6011000000000000001y')).toEqual([
      '6011000000000000001',
    ]);
    expect(cardNumbersIn('AP4222222222222Z')).toEqual(['4222222222222']);
  });

  it('never matches a UUID, even one whose last group is twelve digits', () => {
    // 489605332209 is itself Luhn-valid: only the UUID scrub keeps it out.
    expect(luhnValid('489605332209')).toBe(true);
    // The old check matched it: the drill's 1-in-8 flake.
    expect('0f3c9a2e-7b41-4d2a-9c11-489605332209').toMatch(/\d{12,19}/);
    const ids = [
      '0f3c9a2e-7b41-4d2a-9c11-489605332209',
      'E5B0C2D4-1A2B-4C3D-8E9F-123456789012',
    ];
    expect(
      cardNumbersIn(JSON.stringify({ idempotencyKey: ids[0], ids })),
    ).toEqual([]);
  });

  it('ignores short digit runs and non-Luhn digit runs', () => {
    expect(
      cardNumbersIn('{"cardLast4":"1111","approvalCode":"OK12A"}'),
    ).toEqual([]);
    expect(cardNumbersIn('4111111111111112')).toEqual([]);
    expect(cardNumbersIn('12345678901')).toEqual([]);
  });

  it('a digit run longer than 19 is not a card number', () => {
    expect(cardNumbersIn('41111111111111111111111')).toEqual([]);
  });
});
